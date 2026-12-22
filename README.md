# pi-letaicode

Pi extension for [LetAiCode](https://callyouai.com) (letaicode.cn) models.
Install once, log in with your key(s), and use the whole catalog — when the
site adds models, they show up automatically, no reconfiguration needed.

## What you get

| Provider            | Key type  | Models                                                              |
| ------------------- | --------- | ------------------------------------------------------------------- |
| `letaicode-claude`  | Claude    | Claude Opus 5 / 5.5, Fable 5 / 5.1 / 5.2, Opus 4.5–4.8, Sonnet 4.5–5.5, Haiku 4.5 |
| `letaicode-codex`   | Codex     | GPT-6.2 / 6.1 / 6 / 5.6 (Sol, Terra, Luna, Astra) + GPT Image models |
| `letaicode-gemini`  | Gemini    | Gemini 4 Argon, Gemini 3.8 Flash, Gemini 3.1 Pro Preview             |
| `letaicode-guomo`   | 国产模型   | DeepSeek V4.1 / V4, Kimi K3 / K2.8, GLM 5.3 / 5.2, MiniMax M3.x, Qwen 3.8 Max, Hunyuan Hy4 / Hy3 |

The Claude provider talks to the gateway with the Anthropic Messages format on
`/claude`; the other three use OpenAI Chat Completions on `/codex`.

Vector models (text-embedding-3-*) are listed on the site but Pi has no
embedding support yet, so they are excluded.

## How it works

- **Two routes, one extension.** Codex, Gemini and 国产 models speak OpenAI
  Chat Completions on `https://callyouai.com/codex`; Claude models speak
  Anthropic Messages on `https://callyouai.com/claude`, because the gateway
  requires Anthropic-native adaptive thinking for them. The bundled relay
  routes `/claude/*` to the second upstream.
- **Cached live catalog.** The site serves a public pricing endpoint
  (`/api/promotions/model-pricing`). At Pi startup the extension registers
  synchronously from the on-disk cache (`~/.pi/agent/cache/pi-letaicode-catalog.json`,
  6 h TTL via `LETAICODE_CATALOG_TTL_MS`) or the bundled static snapshot so
  startup never blocks on the network. When the cache is missing or stale, a
  background refresh updates the cache after session start, and `/model`
  refresh fetches on demand (`LETAICODE_OFFLINE=1` skips network fetches
  entirely).
- **Bundled relay.** The gateway's Cloudflare WAF blocks the TLS
  fingerprints of Node/Python HTTP clients; `curl` passes. The extension
  therefore ships a small curl-based relay (`relay/relay.py`, default port
  `18081`) and starts it automatically on the first request of a session. It
  needs `python3` and `curl` on PATH. If your network is not affected by the
  WAF, set `LETAICODE_DIRECT=1` to talk to the gateway directly.
- **Upgrading from 0.2.x.** A relay started by an older Pi session does not
  route `/claude/*`; the extension now refuses to adopt it and tells you to
  stop it (`/letaicode-relay stop` in that session, or
  `pkill -f relay/relay.py`).
- **Reachable upstream.** Requests for Codex, Gemini and 国产 models go to
  `https://callyouai.com/codex` by default (Claude models use the `/claude`
  base — see `LETAICODE_CLAUDE_UPSTREAM`). `letaicode.cn` serves the same
  gateway but is DNS-poisoned and connection-blocked on many mainland-China
  networks — even through VPNs that route `.cn` domains direct. Override with
  `LETAICODE_UPSTREAM`.

## Setup

1. Install the extension (pick one):

   ```bash
   # A) symlink into the extensions dir
   ln -s "$(pwd)" ~/.pi/agent/extensions/pi-letaicode

   # B) or load per session
   pi -e /path/to/pi-letaicode
   ```

2. Create an API key for each key type you want on the LetAiCode site
   (充值 → API keys; the site calls the types Claude Code / Codex / Gemini /
   国产模型).

3. Store the keys — inside Pi, not from the shell. Start a Pi session that was
   started *after* the install (a session that was already running does not
   have the `letaicode-*` providers) and run `/login` once per provider you
   want to use:

   ```
   /login letaicode-claude
   /login letaicode-codex
   /login letaicode-gemini
   /login letaicode-guomo
   ```

   Pi asks for the key (input is hidden) and saves it to Pi's credential
   store, `~/.pi/agent/auth.json` by default (a custom `--agent-dir` moves
   it). Only the providers you use need a key.

   There is no `pi login` command: `pi login letaicode-codex` treats those words
   as a prompt and sends them to your current model, and `pi login --help` just
   prints Pi's general help. The CLI auth commands (`pi auth login` and
   `pi auth check`) do not load extensions either, so they answer
   `Unknown provider` / `provider_not_found` for the `letaicode-*` providers.
   `/login` inside a session is the supported way.

4. Pick a model with `/model`.

Prerequisites for relay mode: `python3` and `curl` installed. Check status
with `/letaicode-relay status`.

### Verifying the install

- **Extension loaded** — type `/login` and choose *Sign in with an API key*:
  the provider list contains `LetAiCode Claude`, `LetAiCode Codex`,
  `LetAiCode Gemini` and `LetAiCode 国产`. In relay mode (the default) the
  session also has the `/letaicode-relay` command — `/letaicode-relay status`
  prints the relay mode, URL and liveness. In direct mode (`LETAICODE_DIRECT=1`)
  that command is intentionally absent. A session that was already running when
  you installed sees none of this; start a new one.
- **No models yet? Expected.** Pi hides models whose credentials cannot be
  resolved, so until `/login` has stored a key, `/model` shows nothing new. This
  is not a failed install.
- **Key stored** — after `/login`, `/model` lists the provider's models, each
  with a `[letaicode-claude]`, `[letaicode-codex]`, `[letaicode-gemini]` or
  `[letaicode-guomo]` badge (`/model` is one flat list sorted by provider, not
  grouped by name). This only confirms that Pi resolved a stored key; it does
  not validate the key against LetAiCode. To check the key itself, send one
  request from a shell and expect `ok`:

  ```bash
  pi -p --no-session --model letaicode-codex/gpt-6.2-sol "reply with exactly: ok"
  ```

- **Do not use `pi auth check`** to verify the install: it reports
  `provider_not_found` for extension providers even when everything works (see
  step 3).

## Environment variables

| Variable                 | Default                        | Effect                                            |
| ------------------------ | ------------------------------ | ------------------------------------------------- |
| `LETAICODE_DIRECT`       | unset                          | `1` = connect to the gateway directly, no relay   |
| `LETAICODE_RELAY_PORT`   | `18081`                        | Local port for the bundled relay                  |
| `LETAICODE_OFFLINE`      | unset                          | `1` = never fetch the live catalog                |
| `LETAICODE_CATALOG_TTL_MS` | `21600000` (6h)              | Disk cache TTL for `$PI_CODING_AGENT_DIR/cache/pi-letaicode-catalog.json` (`0` = always stale) |
| `LETAICODE_UPSTREAM`     | `https://callyouai.com/codex`  | Gateway base URL (e.g. `https://letaicode.cn/codex`) |
| `LETAICODE_CLAUDE_UPSTREAM` | `https://callyouai.com/claude` | Claude (Anthropic Messages) upstream base. Do not end it with `/v1`; Pi appends `/v1/messages`. |
| `LETAICODE_KEEP_THINKING_TAGS` | unset | `1` = do not strip leading `<thinking>…</thinking>` blocks from replies (forensics / upstream reports) |

## Commands

- `/letaicode-relay status` — relay mode, URL, liveness
- `/letaicode-relay start` / `stop` — manual control

## Migrating from a manual models.json setup

If you previously configured `letaicode-*` providers in `models.json`,
remove those blocks: `models.json` overrides win over extension
registrations, and the extension replaces them entirely.

## Notes

- The Claude/Codex/Gemini prices are USD per M tokens; 国产 prices are
  converted from CNY with the site's rate (7) for cost tracking.
- Image models (`gpt-image-*`) are exposed through the chat-completions
  format and included; treat them as experimental in Pi.
- `letaicode-claude/gpt-image-2.5-sunburst` is listed by the gateway but is
  not callable through either chat transport today; proper image-model
  support is tracked in #6.
- The relay only forwards requests to the LetAiCode gateway; your API key is
  sent by Pi with every request and never stored by the extension.
- Some models occasionally emit a literal `<thinking>…</thinking>` progress
  summary at the start of a reply. The extension strips such a leading block
  from the first text block so it never reaches your screen, the session
  file, or the next turn's context. Structured thinking blocks are untouched.
  Set `LETAICODE_KEEP_THINKING_TAGS=1` to keep the raw text.

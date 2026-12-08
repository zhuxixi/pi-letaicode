# Issue #5 README Setup Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the README Setup section literally followable on Pi 1.7/1.8: step 3 stores keys with the in-session `/login <provider>` flow instead of the non-existent `pi login`, and a new "Verifying the install" subsection tells the reader how to confirm each stage.

**Architecture:** Documentation-only edit of `README.md`'s `## Setup` section — no code, tests, or config change. Correctness is pinned by line-based `rg`/`awk` static checks (A1–A6, A8) on the exact text, environment checks against the locally installed Pi 1.8.0 (A7), and three TUI steps the user runs (U1–U3).

**Tech Stack:** Markdown; ripgrep (`rg`); `awk`; Pi 1.8.0 CLI (`pi`, `pi auth`); `npm` (only to prove nothing else changed).

**Spec:** `docs/superpowers/specs/2026-12-08-issue-5-readme-setup-design.md` (sha256 `dafd199b0287524c442154347b969b82b2a9ea5ff5b48e4aa2b094338602dfbb`)

## Global Constraints

- **Work from:** `/home/elling/work/git-repo/pi-letaicode/.pi/worktrees/issue-5-readme-setup` (the worktree, `WT` below). Run every command from `WT`; never edit the main checkout at `/home/elling/work/git-repo/pi-letaicode`.
- **Only `README.md` may change.** No edits to `src/`, `relay/`, `test/`, `package.json`, `package-lock.json`, `tsconfig.json`. (`docs/superpowers/` already holds the spec and this plan, committed by the workflow; do not touch them.)
- **README text is copied character-for-character from spec §4.1 / §4.2** — including the three-space indentation of the nested code block, the untagged ```` ``` ```` fence (no `bash` tag), the two-space-indented ```` ```bash ```` block inside the "Key stored" bullet, and the line breaks inside the warning paragraph (`pi auth login` and `pi auth check` each on one line; the line-based check A8 depends on it).
- **Never run `pi login <provider>` without `--help`** — Pi treats the words as a prompt and sends them to the current model (may start the relay). Never run `/login` or `/logout`, and never write `~/.pi/agent/auth.json`. The only `pi` commands allowed are the read-only ones listed in Task 3 (A7, U1-RPC).
- Conventional commit messages (`docs: …`); stage by file (`git add README.md`), never `git add -A`.
- `~/.pi/agent/extensions/pi-letaicode` is a symlink to the **main** checkout. That is fine: this change is docs-only, so the loaded extension is identical to the branch's.

## Review Focus

1. **A reader on a future Pi where `/login <provider>` stops accepting extension providers** — expected: the README's failure-mode notes still let them recognise what happened. Pinned by A7's version-specific environment checks (they fail loudly on a Pi whose behaviour changed) — Task 3.
2. **GitHub rendering of a fenced block nested inside a numbered-list item** — expected: renders as a code block inside step 3, not as a broken list. Pinned by the indentation check `awk '/^3\. Store the keys/,/^4\. Pick a model/' README.md | rg -c '^   ```$'` → `2` — Task 1, Step 3.
3. **A reader whose session predates the install runs `/login letaicode-…` and finds no provider** — expected: README says to start a session started *after* the install. Pinned by `rg -c 'started \*after\* the install' README.md` → `1` — Task 1, Step 3.
4. **A reader skips to "Verifying the install" and misses the `pi auth …` dead end explained only in step 3** — expected: the subsection points back to step 3. Pinned by `awk '/^### Verifying the install/,/^## Environment variables/' README.md | rg -c 'step 3'` → `1` — Task 2, Step 3.
5. **Edits leak outside Setup (Commands, Notes, tables)** — expected: untouched. Pinned by the hunk-range check in Task 3, Step 2 (every `@@` hunk of `git diff -U0 main...HEAD -- README.md` starts within the Setup block, lines 51–82 of the original file).

## Rulings recorded before implementation (please sanity-check in review)

1. **A5 adapted.** The spec's literal A5 ("`git diff --name-only main...HEAD` prints exactly `README.md`") cannot hold: the github-issue-driven workflow commits the spec and this plan under `docs/superpowers/` on the same branch (PR #9 did the same). A5 is therefore executed as `git diff --name-only main...HEAD | rg -v '^(README\.md|docs/superpowers/)'` → no output, which preserves the spec's intent (no code/test/config change). Recorded in the PR body.
2. **U1 executed twice.** The implementer runs the RPC-mode equivalent of U1 (`/letaicode-relay status` → `disposition: handled`) as supporting evidence; the TUI-literal U1 remains a user step. **U2/U3 modify the user's real credentials and are user-only** — they stay `pending` in the PR until the user runs them.
3. **Spec revised after the final whole-branch review (v4).** `/model` shows `[letaicode-<type>]` badges (no groups); 'Key stored' replaces 'Keys work' and says listing ≠ validation; 'Extension loaded' goes through the `/login` provider list because `/letaicode-relay` is absent in direct mode; auth.json marked as the default path. Acceptance gains A7's read-only grep of model-selector.js and A9 (static, `src/index.ts`).

---

### Task 1: Rewrite Setup step 3

**Files:**
- Modify: `README.md:67-77` (from the line `3. Store the keys:` through the parenthesised `(Only the providers you use need a key; …)` line; stop before the line `4. Pick a model with` `/model` `.`)
- Test: the `rg`/`awk` checks below (static; no test file)

**Interfaces:**
- Consumes: spec §4.1 text.
- Produces: a Setup step 3 that Task 2's subsection cross-references ("see step 3") and that Task 3's A1/A2/A8 checks read.

- [ ] **Step 1: Run the checks that must fail before the change**

Run (from `WT`):

```bash
rg -c '^\s*pi login\b' README.md            # expect 4 (the broken lines)
rg -o '^\s*/login letaicode-(claude|codex|gemini|guomo)\b' README.md | sort -u | wc -l   # expect 0
```

Expected: `4` and `0`.

- [ ] **Step 2: Replace the step-3 block with the exact spec §4.1 text**

Delete the current block (the `3. Store the keys:` heading line, the ```bash fence with the four `pi login …` lines, and the parenthesised line after it) and paste this in its place, verbatim:

```markdown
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
```

- [ ] **Step 3: Run the checks that must pass after the change**

```bash
! rg -n '^\s*pi login\b' README.md          # no match, rg exits 1
rg -o '^\s*/login letaicode-(claude|codex|gemini|guomo)\b' README.md | sort -u | wc -l   # 4
awk '/^3\. Store the keys/,/^4\. Pick a model/' README.md | rg -o 'pi auth login|pi auth check' | sort -u | wc -l   # 2
awk '/^3\. Store the keys/,/^4\. Pick a model/' README.md | rg -c '^\s*```bash'          # no match, rg exits 1
awk '/^3\. Store the keys/,/^4\. Pick a model/' README.md | rg -c '^\s*```$'            # 2
awk '/^3\. Store the keys/,/^4\. Pick a model/' README.md | rg -c '^   ```$'              # 2 (both fences indented 3 spaces)
rg -c 'started \*after\* the install' README.md                                           # 1
```

Expected: no match / `4` / `2` / no match / `2` / `2` / `1`. Any other value means the pasted text drifted from §4.1 — fix the text, not the check.

- [ ] **Step 4: Confirm nothing else moved**

```bash
git diff --stat
```

Expected: only `README.md | … ` (one file).

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "docs: replace pi login with in-session /login in README setup"
```

### Task 2: Add the "Verifying the install" subsection

**Files:**
- Modify: `README.md` — insert right after the two lines that start with `Prerequisites for relay mode:` and `with` (they end with `/letaicode-relay status` `.`), before the blank line that precedes `## Environment variables`
- Test: the `rg`/`awk` checks below (static; no test file)

**Interfaces:**
- Consumes: spec §4.2 text; step 3 from Task 1 (the subsection says "see step 3").
- Produces: the `### Verifying the install` heading that Task 3's A3 check locates between `## Setup` and `## Environment variables`.

- [ ] **Step 1: Run the check that must fail before the change**

```bash
rg -n '^## Setup|^### Verifying the install|^## Environment variables' README.md
```

Expected: two lines only (`## Setup`, `## Environment variables`).

- [ ] **Step 2: Insert the exact spec §4.2 text**

Insert the following block followed by one blank line, so that the file reads: prerequisites lines → blank line → `### Verifying the install` → bullets → blank line → `## Environment variables`:

```markdown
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
```

- [ ] **Step 3: Run the checks that must pass after the change**

```bash
rg -n '^## Setup|^### Verifying the install|^## Environment variables' README.md      # exactly 3 lines, in this order
awk '/^### Verifying the install/,/^## Environment variables/' README.md | rg -c '/letaicode-relay status'   # >= 1
awk '/^### Verifying the install/,/^## Environment variables/' README.md | rg -c '/model'                      # >= 1
awk '/^### Verifying the install/,/^## Environment variables/' README.md | rg -c 'provider_not_found'           # >= 1
awk '/^### Verifying the install/,/^## Environment variables/' README.md | rg -c 'step 3'                        # 1
diff <(rg -o 'letaicode-(claude|codex|gemini|guomo)' README.md | sort -u) <(rg -o '"letaicode-(claude|codex|gemini|guomo)"' src/catalog.ts | tr -d '"' | sort -u) && echo SAME   # SAME
echo "$(rg -o 'letaicode-(claude|codex|gemini|guomo)' README.md | sort -u | wc -l),$(rg -o '"letaicode-(claude|codex|gemini|guomo)"' src/catalog.ts | tr -d '"' | sort -u | wc -l)"   # 4,4
rg -c '^\s*```' README.md      # 6 (even — A6 fence parity; the nested ```bash block inside "Key stored" is the only ```bash fence allowed in the subsection)
```

Expected: 3 ordered lines / `>=1` / `>=1` / `>=1` / `1` / `SAME` / `4,4` / `6`.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: add Verifying the install subsection to README setup"
```

### Task 3: Acceptance sweep (A1–A8, U1-RPC)

**Files:**
- Read only: `README.md`, `src/catalog.ts`, `~/.pi/agent/auth.json` (keys' names only — never print key values)
- Produces: the raw outputs of every check, pasted verbatim into the implementer's final report (the controller writes the acceptance ledger).

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: evidence for the PR body's acceptance table.

- [ ] **Step 1: Static checks A1–A4, A6 (fence parity), A8, A9**

Run every command from Task 1 Step 3 and Task 2 Step 3 once more and paste the outputs. Expected: identical to those steps. Then A9 (added by spec v4).

```bash
rg -c '^\s*```' README.md      # even number (A6, fence parity) — 6
rg -n 'if \(!DIRECT\) \{' src/index.ts                        # A9 — one line, its number is the smaller one
rg -n 'registerCommand\("letaicode-relay"' src/index.ts       # A9 — one line, numbered after the `if (!DIRECT)` line (registration sits inside the conditional block)
```

- [ ] **Step 2: A5 (adapted) + hunk-range check**

```bash
git diff --name-only main...HEAD | rg -v '^(README\.md|docs/superpowers/)'   # expect no output, rg exits 1
git diff -U0 main...HEAD -- README.md | rg '^@@'                              # every hunk starts at an original line between 51 and 82
```

Expected: no output for the first; for the second, each `@@ -N,M +…` has `51 <= N <= 82` (the original Setup block spans lines 51–82 of `main`).

- [ ] **Step 3: A6 — prove no code moved**

```bash
[ -d node_modules ] || npm ci --no-audit --no-fund
npm test          # expect "50 pass", 0 fail
npm run typecheck # expect 0 errors (tsc prints nothing)
```

- [ ] **Step 4: A7 — environment facts (read-only; record auth.json key names before and after)**

```bash
jq -r 'keys | join(",")' ~/.pi/agent/auth.json > /tmp/issue5-authkeys-before.txt   # provider names only
pi login --help; echo "exit=$?"                                                    # first line: "pi - AI coding assistant with read, bash, edit, write tools", exit 0
pi auth login letaicode-codex --api-key </dev/null; echo "exit=$?"                  # stderr: Unknown provider "letaicode-codex"., exit 1
pi auth check --provider letaicode-codex --json; echo "exit=$?"                     # JSON contains "provider_not_found", exit 1
rg -c '\[\$\{item\.provider\}\]' /home/elling/.pi/agent/install/releases/1.8.0/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/model-selector.js   # >= 1 (the `[${item.provider}]` badge — /model is one flat list sorted by provider, not display-name groups)
jq -r 'keys | join(",")' ~/.pi/agent/auth.json > /tmp/issue5-authkeys-after.txt
diff /tmp/issue5-authkeys-before.txt /tmp/issue5-authkeys-after.txt && echo AUTHJSON-UNCHANGED
```

Expected: as annotated (badge grep ≥ 1); `AUTHJSON-UNCHANGED`. Do **not** run `pi login letaicode-codex` (no `--help`). The direct-mode RPC probe must **not** be run either — never send `/letaicode-relay status` with `LETAICODE_DIRECT=1`: an unregistered command is passed to the model as a prompt, i.e. a real request; direct-mode absence is proven statically by A9.

- [ ] **Step 5: U1 (RPC variant) — the extension command is recognised in a fresh session**

```bash
(printf '%s\n' '{"id":"c","type":"prompt","message":"/letaicode-relay status"}'; sleep 10) \
  | env LETAICODE_OFFLINE=1 pi --mode rpc --no-session \
  | jq -r 'select(.command=="prompt") | .data.disposition'      # expect "handled"
```

Expected: exactly `handled` (an unknown command would come back as `started`, i.e. sent to the model). Record the output.

- [ ] **Step 6: Report**

Return: every command's verbatim output, the two commit SHAs (`git log --oneline -3`), and `git status --short` (expect empty). No ledger file is written by the implementer.

### Task 4: Manual verification (U1–U3) — post-implementation, user only

**Files:** none (TUI session against the installed extension; the symlink points at the main checkout, which is identical to this branch for code).

- [ ] **Step 1 (U1):** Start a **new** Pi session (after the branch is checked out or merged). Type `/login` and choose *Sign in with an API key*: pass when the provider list contains `LetAiCode Claude`, `LetAiCode Codex`, `LetAiCode Gemini` and `LetAiCode 国产` (in both relay and direct mode, before any key is stored). In relay mode, also type `/letaicode-relay status`: pass when the command is handled by the extension (not sent to the model) and prints the relay mode and URL. In direct mode (`LETAICODE_DIRECT=1`) that command does not exist — expected.
- [ ] **Step 2 (U2):** In that session type `/logout` (**no argument** — 1.8.0 matches the exact string; `/logout letaicode-codex` would be sent to the model as a prompt), pick `LetAiCode Codex`, confirm, then open `/model`. Pass: no `[letaicode-codex]`-badged entries any more; entries of other logged-in providers still listed.
- [ ] **Step 3 (U3):** Type `/login letaicode-codex`, paste the real key (input hidden), confirm, open `/model`. Pass: `[letaicode-codex]`-badged models are back (≥ 1) and `jq -r 'keys | join(",")' ~/.pi/agent/auth.json` lists `letaicode-codex` again. Optional: run the `pi -p …` command from the README's "Key stored" bullet in a shell — it should reply `ok`. Record only "entry present" — never the key.

Status until the user runs these: **pending** (not implied passing).

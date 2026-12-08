# Spec — issue #5: README setup — replace `pi login`, document how to verify the install

Drafted: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-07T22:58:00+08:00
Revised: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-07T23:20:00+08:00（round 1：R1-G1/G2/G3、R1-D1–D4，全部接受并改）
Revised: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-07T23:30:00+08:00（round 2：R2-G1、R2-D1–D4，全部接受并改）
Revised: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-08T23:40:00+08:00（final whole-branch review：3 Important——`/model` 是带 `[provider]` 徽标的平铺列表而非按显示名分组；"Keys work" 把"已存 key"说成了"key 有效"；direct 模式下没有 `/letaicode-relay`；1 Minor——`auth.json` 是默认路径）
Revised: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-09T00:05:00+08:00（A9 的 rg 命令把表格转义 `\|` 带进了命令本身，拆成两条不含管道的命令；修复波次 1 的唯一 concerns）

## 1. Problem

`README.md` → Setup → step 3 tells the reader to run `pi login letaicode-<type>` in a shell. On Pi 1.7/1.8
there is no `pi login` subcommand: the two words are positional arguments, i.e. a *prompt* — in a terminal Pi
starts a session and sends `login` / `letaicode-codex` to the current model (with this extension installed,
that can also start the relay and cost a request); only `pi login --help` prints the top-level help, because
`--help` is a flag, which is the symptom the issue author saw. Either way nothing tells the reader that
nothing was logged in. Nothing in the README then tells the reader how to confirm the extension is loaded or
the key works, and the obvious CLI candidate (`pi auth check`) reports `provider_not_found` even when
everything is fine.

## 2. Root cause (research round 1, `research/round1-login-path.md`)

- `pi login` was written in the first commit (`37a0d52`) and carried through unchanged; it never existed as a
  command in Pi 1.7/1.8. `dist/cli/args.js:298-299` pushes every non-flag positional into `messages`; the only
  `login` subcommand is `auth login` (`dist/main.js:135`); `printHelp` runs only when `parsed.help` is set
  (`dist/main.js:802-808`). So `pi login letaicode-codex` is a prompt, and `pi login --help` is the general help.
- The replacement proposed in the issue, **`pi auth login <provider> --api-key`, does not work either**: the CLI
  auth commands (`login`, `logout`, `check`, `print-api-key`) build their `ModelRuntime` without loading
  extensions (`dist/main.js` → `runAuthLoginCommand` → `ModelRuntime.create({ allowModelNetwork: false })`), so
  they only know built-in and `models.json` providers. Verified on this machine: `Unknown provider
  "letaicode-codex"`, exit 1. The JFox note behind the issue predates the removal of the manual `models.json`
  entries (2026-12-06), which is why it worked then.
- **The working path is `/login <provider>` inside a Pi session.** `handleLoginCommand` → `getLoginProviderOptions()`
  iterates the session's provider list (extension providers included), and `composeApiKeyAuth` gives an extension
  provider without an `apiKey` config a default login that prompts `Enter API key` with secret input. This is the
  documented contract (`docs/extensions.md`: "without it, users store a key with `/login`").
- Install-verification signals: `/letaicode-relay status` exists only in sessions started after the install
  (extensions load at startup); `/model` hides models whose credentials cannot be resolved until a key is stored;
  `pi auth check` → `provider_not_found` is structural, not a failure.
- Side check: step 1 option B (`pi -e <repo dir>`) loads the extension on 1.8.0 (RPC probe → `handled`), so step 1
  needs no change.

## 3. Goal and non-goals

**Goal.** A reader can go from clone to a working `letaicode-*` model by following README Setup literally, and can
tell whether each stage (extension loaded → key stored → model selectable) succeeded.

**In scope.**
- Setup step 3: replace the `pi login` block with `/login <provider>` run inside Pi, plus a short note on why
  `pi login` and the `pi auth …` commands are dead ends for this extension.
- New `### Verifying the install` subsection under `## Setup`.
- Minimal wording touch on step 4 so it points at the new subsection.

**Non-goals.**
- Any code, test, `package.json`, or relay change — the extension already behaves correctly; only its documentation
  is wrong. (`npm test` / `npm run typecheck` must stay untouched and green.)
- Documenting `/logout`, API-key rotation, or `models.json` migration beyond what the README already says.
- Recommending `/reload` as an alternative to a new session: it exists and its banner says it reloads extensions, but
  whether it picks up a *newly installed* extension was not verified; the README will recommend a new session.
- Fixing the Pi CLI (`pi auth login` ignoring extensions) — upstream behaviour, out of this repo's hands.

## 4. Design — exact README changes

### 4.1 Setup step 3 (replaces the current bash block and the parenthesised line after it)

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

### 4.2 New subsection, inserted after the "Prerequisites for relay mode …" line and before `## Environment variables`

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

### 4.3 Step 4

Unchanged text ("4. Pick a model with `/model`.") — the new subsection sits right below the prerequisites line,
so a reader who reaches step 4 and sees no models finds the explanation without leaving Setup. No other section
(`What you get`, `How it works`, `Environment variables`, `Commands`, `Migrating…`, `Notes`) changes.

### 4.4 Wording decisions (so the reviewer can challenge them)

| Decision | Why |
|---|---|
| Say "inside Pi, not from the shell" first | The old text's shape (a bash block) is what made readers reach for a shell command; the new lead sentence breaks that reflex before the code block. |
| "started *after* the install" in step 3 | Extension providers are registered when the session starts; in a session that predates the install `/login letaicode-claude` finds no provider and falls back to the empty selector (`findMatchingProviders` → `showLoginProviderSelector`). Same timing constraint the verification subsection states for `/letaicode-relay`. |
| Describe `pi login <provider>` as "sends them to your current model", not "prints help" | That is the real failure mode (`args.js:298-299`, no `login` branch in `main.js`); "prints help" is only true for `pi login --help`, which is what the issue author observed. A reader who already ran `pi login …` must recognise what happened to their words. |
| Code fence has no `bash` language tag | The four lines are TUI input, not shell; a `bash` tag would reintroduce the "paste into a terminal" reading. |
| Mention `pi auth login` / `pi auth check` by name | Both are the first thing a reader tries after `pi login` fails; naming them with their exact error strings makes the dead end recognisable in one glance. Each name is kept on a single line so A8's line-based `rg` can see it. |
| "`~/.pi/agent/auth.json` by default" | `getAuthPath()` returns `<agent-dir>/auth.json` and the agent dir can be moved by `--agent-dir` / `PI_CODING_AGENT_DIR` (`dist/config.js:517-522`, `docs/configuration.md:9,17`); also stated in `docs/providers.md:14`, `docs/models.md:19`, `docs/configuration.md:17` and in the `pi auth --help` output ("Credentials are stored in ~/.pi/agent/auth.json"); `getAuthPath()` in `dist/config.js`. Tells the reader where to look without exposing the key. |
| "Pi asks for the key (input is hidden)" | Matches `composeApiKeyAuth`'s default login (`interaction.prompt({ type: "secret", message: "Enter API key" })`). |
| Recommend a new session, not `/reload` | New session is guaranteed (extensions load at startup); `/reload` for a *newly installed* extension is unverified. |
| "Extension loaded" is checked through the `/login` provider list, not `/letaicode-relay` alone | `/letaicode-relay` is registered only when `!DIRECT` (`src/index.ts:67-91`), so in direct mode it does not exist; the `/login` list (`getLoginProviderOptions` → `provider.name`, rendered by `oauth-selector.js:139-143`) shows the four `name` values from `src/catalog.ts` in both modes and before any key is stored. |
| "`/model` lists … with a `[letaicode-…]` badge", not "groups" | `/model` renders one flat list sorted by provider with a `[${item.provider}]` badge (`dist/modes/interactive/components/model-selector.js:184-201, 279-283`); there are no display-name group headers, so a reader looking for a `LetAiCode Codex` group would not find one. |
| "Key stored", not "Keys work", plus an explicit request command | A stored non-empty key is "configured" without any network call (`dist/core/provider-composer.js:261-266`), so appearing in `/model` does not validate the key; the only true check is a real request, hence the `pi -p …` line (form used in PR #9's acceptance and the JFox note). |

## 5. Fact traceability (every README assertion ↔ where it comes from)

| README assertion | Source |
|---|---|
| `pi login <provider>` sends the words as a prompt; `pi login --help` prints general help, exit 0 | `dist/cli/args.js:298-299` (non-flag positionals → `messages`); `dist/main.js:135` (only `auth login` is a subcommand); `dist/main.js:802-808` (`parsed.help` → `printHelp`); empirical `pi login --help` → top-level help, exit 0 |
| `pi auth login` → `Unknown provider`, `pi auth check` → `provider_not_found` for `letaicode-*` | `runAuthLoginCommand` builds the runtime without extensions; empirical |
| `/login <provider>` works for extension providers | `handleLoginCommand` / `getLoginProviderOptions` / `composeApiKeyAuth`; `docs/extensions.md` §registerProvider |
| Key stored in `~/.pi/agent/auth.json` by default | `docs/providers.md:14`, `docs/models.md:19`, `docs/configuration.md:17`; `pi auth --help` ("Credentials are stored in ~/.pi/agent/auth.json"); `getAuthPath()` → `<agent-dir>/auth.json` (`dist/config.js:517-522,540`), agent dir movable via `--agent-dir` / `PI_CODING_AGENT_DIR` (`docs/configuration.md:9`) |
| Input hidden | `prompt({ type: "secret" })` |
| Extension commands only in sessions started after the install | Extensions load at startup: `docs/extensions.md:9` (auto-discovery from `~/.pi/agent/extensions/`), `## Extension Locations` (`:123`), `### Startup Events` (`:427`); JFox note 「安装方式与加载验证」 |
| Models hidden until a key is stored | `snapshot.available = all.filter(m => configuredProviders.has(m.provider))`; selector hint text |
| `/letaicode-relay status` prints mode, URL, liveness — relay mode only | README `## Commands` (already documented); RPC probe returns `handled` in relay mode and `started` (command absent) with `LETAICODE_DIRECT=1`; `src/index.ts:67-91` registers the command inside `if (!DIRECT)` |
| `/login` → *Sign in with an API key* lists `LetAiCode Claude` / `Codex` / `Gemini` / `国产` | `interactive-mode.js` `showLoginAuthTypeSelector` (label "Sign in with an API key") → `getLoginProviderOptions("api_key")` pushes `{ id, name: provider.name }` for every provider with `auth.apiKey`, configured or not; `oauth-selector.js:139-143` renders `provider.name`; names are `PROVIDER_IDS[].name` in `src/catalog.ts:330-333` |
| `/model` shows the models with a `[letaicode-<type>]` badge, flat list sorted by provider | `dist/modes/interactive/components/model-selector.js:184-201` (sort by `provider`), `:279-283` (`[${item.provider}]` badge, no group headers) |
| Appearing in `/model` means "key stored", not "key valid" | `dist/core/provider-composer.js:261-266`: a stored credential with a non-empty key is reported configured with no network call; availability follows configuration (`dist/core/model-runtime.js:191-208`) |
| `pi -p --no-session --model letaicode-codex/gpt-6.2-sol "reply with exactly: ok"` as the real key check | Same form as PR #9's acceptance commands and the JFox note 「pi 1.8 的 auth login 用法与 auth check 的盲区」; model id exists in the catalog (`pi --list-models letaicode` lists `letaicode-codex` models) |

## 6. Acceptance matrix

| ID | 功能点 | 验收方式 | 具体验证 | 通过标准 |
|----|--------|----------|----------|----------|
| A1 | README 不再含任何 `pi login` 命令行 | 自动化验证（static） | `rg -n '^\s*pi login\b' README.md`（worktree 根目录） | 无匹配（rg exit 1） |
| A2 | 步骤 3 给出四个 provider 的 `/login` 行 | 自动化验证（static） | `rg -o '^\s*/login letaicode-(claude\|codex\|gemini\|guomo)\b' README.md \| sort -u \| wc -l` | 输出 `4` |
| A3 | 「Verifying the install」小节存在、位置正确、含三个信号 | 自动化验证（static） | 位置：`rg -n '^## Setup\|^### Verifying the install\|^## Environment variables' README.md`。信号（各自独立计数）：`awk '/^### Verifying the install/,/^## Environment variables/' README.md \| rg -c '/letaicode-relay status'`、同管道 `rg -c '/model'`、同管道 `rg -c 'provider_not_found'` | 位置恰好三行且顺序为 Setup < Verifying < Environment variables；三个独立计数各 ≥ 1 |
| A4 | README 中的 provider id 与扩展一致 | 自动化验证（static） | `diff <(rg -o 'letaicode-(claude\|codex\|gemini\|guomo)' README.md \| sort -u) <(rg -o '"letaicode-(claude\|codex\|gemini\|guomo)"' src/catalog.ts \| tr -d '"' \| sort -u)`；并打印两侧确认各含 4 个 id | 无差异输出，且两侧各 4 行 |
| A5 | 改动仅限 README | 自动化验证（static） | `git diff --name-only main...HEAD` | 恰好一行 `README.md` |
| A6 | Markdown 结构完好 | 自动化验证（static） | `rg -c '^\s*```' README.md`（偶数）；`npm test` 与 `npm run typecheck` | 围栏数为偶数；两条命令仍为绿（证明未误触代码） |
| A7 | README 断言的环境事实在本机 Pi 1.8.0 上成立 | 自动化验证（integration） | 依次执行（全部无副作用：不发 prompt、不启 relay、不写 auth.json）：`pi login --help; echo $?`；`pi auth login letaicode-codex --api-key </dev/null`；`pi auth check --provider letaicode-codex --json`；`rg -c '\[\$\{item\.provider\}\]' /home/elling/.pi/agent/install/releases/1.8.0/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/model-selector.js`（只读 grep，证明 `/model` 用 `[provider]` 徽标而非分组）。**禁止**把 `pi login letaicode-codex`（无 `--help`）当检查命令跑——它会把这两个词当 prompt 发出去 | 依次为：exit 0 且输出首行为 `pi - AI coding assistant with read, bash, edit, write tools`（顶层帮助；真实子命令如 `pi auth --help` 首行是 `Usage:`）；stderr 含 `Unknown provider`；JSON 含 `provider_not_found`；grep 计数 ≥ 1。任一不符 → 记为失败并在 PR 写明（意味着 README 说明需随 Pi 版本更新），不得忽略。**不要**用 RPC 探针在 `LETAICODE_DIRECT=1` 下发 `/letaicode-relay status` 来验证「命令不存在」——命令未注册时该串会作为 prompt 发给模型（真实请求）；direct 模式的缺席由 A9 在源码上证明。「两个词被当作 prompt」本身不可无副作用地观测，以 §5 的代码出处为准 |
| A8 | 步骤 3 的警告句与无语言标签围栏（§4.4 两条 wording 决策） | 自动化验证（static） | `awk '/^3\. Store the keys/,/^4\. Pick a model/' README.md \| rg -o 'pi auth login\|pi auth check' \| sort -u \| wc -l`；同 awk 区间 `rg -c '^\s*```bash'`；同 awk 区间 `rg -c '^\s*```$'` | 依次为：`2`（两个命令名都被点名）；无匹配（rg exit 1、无输出，即无 bash 标签）；`≥ 2`（开、闭两个无标签围栏） |
| A9 | `/letaicode-relay` 只在 relay 模式注册（direct 模式缺席是设计而非故障） | 自动化验证（static） | 两条命令：`rg -n 'if \(!DIRECT\) \{' src/index.ts` 与 `rg -n 'registerCommand\("letaicode-relay"' src/index.ts`（表格内不能写 `\|`，故拆成两条） | 各恰好一行，且 `if (!DIRECT)` 的行号小于 `registerCommand("letaicode-relay"` 的行号（注册在条件块内） |
| U1 | 扩展加载信号可用（两种模式） | 用户实测 | 安装后**新开**会话，输入 `/login`，选 *Sign in with an API key*；relay 模式下再输入 `/letaicode-relay status` | provider 列表含 `LetAiCode Claude` / `LetAiCode Codex` / `LetAiCode Gemini` / `LetAiCode 国产` 四项；`/letaicode-relay status` 被扩展接住（未作为提问发给模型），输出含 relay 模式与 URL（direct 模式下该命令不存在，属预期） |
| U2 | 未登录时模型被隐藏 | 用户实测 | 在该会话里输入 `/logout`（**不带参数**——1.8.0 的 `/logout` 只匹配整串，`/logout letaicode-codex` 会被当成 prompt 发给模型），在弹出的选择器里选 `LetAiCode Codex` 确认登出，再打开 `/model` | 列表中不再有带 `[letaicode-codex]` 徽标的条目（其余已登录 provider 的条目仍在） |
| U3 | `/login <provider>` 路径可用 | 用户实测 | 同一会话 `/login letaicode-codex` → 粘贴真实 key（输入不回显）→ 确认 → `/model` | 出现已保存提示；`/model` 重新列出带 `[letaicode-codex]` 徽标的模型（≥ 1 个）；`~/.pi/agent/auth.json` 重新含 `letaicode-codex` 条目（`jq 'keys'` 查看，不打印 key 值）；可选：在 shell 里跑 README「Key stored」一条中的 `pi -p …` 命令，回复为 `ok` |

**U1–U3 共享前置与说明：**
1. 本 issue 不改代码，被加载的扩展行为与 `main` 完全相同，所以 U1–U3 验证的是「README 的说法是否属实」，可在
   开 PR **之前**直接在 `main` 上执行（软链指向主 checkout 即可）；不需要改软链到 worktree。
2. U2/U3 会改动真实的 `~/.pi/agent/auth.json`（登出再登入 `letaicode-codex`），执行前确认手头有该 key（站点
   充值 → API keys）。没有 key 时 U2/U3 记 `pending`，不得写成通过。
3. U3 的通过判据里不得出现 key 明文；记录只写「条目存在」。
4. U2 的 `/logout` 选择器只列出已存凭证的 provider（`getLogoutProviderOptions`），API key 与 OAuth 都在内；登出后
   `updateAvailableProviderCount()` 立即刷新，不需要重启会话。
5. 可执行时机：spec 批准后、开 PR 前（A 项在 worktree 实现完成后跑）。

**为什么 U1–U3 是用户实测：** 三项都需要交互式 TUI（`/login` 的隐藏输入无法在管道里完成，`docs/cli.md` 也写明
交互式终端是硬要求），且 U2/U3 改动用户真实凭据。A7 已把能在非交互环境核实的环境事实机械化，剩下的只有 TUI 流程。

## 7. Testability split (hard constraint for implementation)

Docs-only: there are no code units to split. The split is **per README claim**:

- Each factual claim in §4.1/§4.2 maps to exactly one mechanical check in §6 (A1–A8) or one manual step (U1–U3);
  no claim is left without a check, and no check tests something the README does not say. The two wording decisions
  in §4.4 (named `pi auth …` dead ends, untagged fence) are checked by A8.
- The implementer changes **only** `README.md`, only the Setup section (step 3, the new subsection, nothing else);
  A5 enforces the file boundary, A3 enforces the section boundary.
- No helper scripts are added to the repo for A1–A6: the checks are one-liners recorded in the plan and run from
  the worktree root; A7 is run against the locally installed `pi` and its result is pasted into the PR body.

## 8. Files touched

| File | Change |
|---|---|
| `README.md` | Setup step 3 rewritten (§4.1); `### Verifying the install` inserted (§4.2); no other section touched |

## 9. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| A future Pi release makes `pi auth …` extension-aware, so the "dead end" note goes stale | Low | A7 fails on such a version and forces a README update; the `/login` instruction stays correct regardless |
| A reader already ran `pi login letaicode-<type>` in a terminal → the words went to their model as a prompt (possibly a billed request, possibly a relay start) | Medium (it is the README's own history) | The step-3 note names this failure mode explicitly so the reader recognises what happened; nothing to undo — no credential was written |
| `/reload` would have been a shorter instruction than "start a new session" | — | Deliberately omitted (unverified for newly installed extensions); can be added later with evidence |
| Reader logs in to a provider whose key type they do not own → `/model` shows no `[letaicode-…]` entries for it | — | Covered by "Only the providers you use need a key" + the "Key stored" bullet naming the badge per provider |
| Reader concludes from `/model` that the key is valid, then hits 401/403 on the first request | Medium | The "Key stored" bullet says explicitly that listing ≠ validation and gives the one-request check |
| U2/U3 cannot be run before the PR (no key at hand) | Medium | Marked `pending` honestly; they verify documentation claims, not new code, so merge is not blocked by them |

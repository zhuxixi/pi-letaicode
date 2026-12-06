# 方案：给 zhuxixi/pi-letaicode 接入 Zima CR（webhook 触发式 PR 自动审查）

## Context

`zhuxixi/pi-letaicode` 目前完全没有接入 Zima CR（Zima Blue 的 PR 自动代码审查）：

- 仓库侧：`gh api repos/zhuxixi/pi-letaicode/hooks` 返回空；没有 `zima:needs-review` / `zima:needs-fix` 标签；没有 `.github/`。
- 本机侧：`~/.zima/configs/` 下没有 `pi-letaicode-*` 四件套；`~/.config/systemd/user/zima-webhook.service` 的 ExecStart 已绑定 9 组 `--pjob/--repo` 路由，不含 pi-letaicode。

目标：给该仓库任意 PR 打上 `zima:needs-review` 后，几秒内自动触发 pi 驱动的 CR 审查，审查结果以 PR 评论发出，并按结论流转标签（通过→摘 `needs-review`；有问题→打 `needs-fix` 并摘 `needs-review`）。

接入**不需要改仓库里的任何文件**，全部是本机 Zima 配置 + GitHub 仓库设置。本机已接入 9 个仓库，`pi-auto-rename`（2026-08-25 接入，agent 模型今天刚升到 glm-5.4）是最近的可复制样板。

## Approach

照搬 `pi-auto-rename` 的 pi 型 CR 四件套（agent / workflow / variable / pjob），用 `sed` 从它的 4 个 YAML 派生出 `pi-letaicode` 版本；再把新 pjob 作为第 10 组路由追加进 webhook 服务的 systemd unit；然后在 GitHub 侧建 webhook 和两个标签。顺序固定为：**四件套 → 标签 → systemd 路由 → GitHub webhook → 验证**，其中「标签和 webhook 就绪」必须早于「第一次打触发标签」，否则 `labeled` 事件会丢且 smee 不重放。

链路：PR 打 `zima:needs-review` → GitHub `pull_request.labeled` 事件 → smee 通道 `https://smee.io/YLZzBRxlywCw5L13` → 本机 `zima-webhook.service`（按 repo 路由到 `pi-letaicode-pi-cr-job`）→ `zima pjob run` 后台拉起 `pi -p`（provider `zai-coding-cn` / `glm-5.4` / thinking max）→ pi 加载 `github-code-review-batch` skill 审查 → 末尾输出 `<zima-review>` XML → postExec 流转标签。

## Files to modify

仓库 `pi-letaicode` 的代码零改动；本文件作为接入记录随仓库提交。

本机新增 4 个文件（`~/.zima/configs/` 下）：

| 文件 | 来源 |
|---|---|
| `agents/pi-letaicode-pi-cr-agent.yaml` | `agents/pi-auto-rename-pi-cr-agent.yaml` |
| `workflows/pi-letaicode-pi-cr-workflow.yaml` | `workflows/pi-auto-rename-pi-cr-workflow.yaml` |
| `variables/pi-letaicode-pi-cr-vars.yaml` | `variables/pi-auto-rename-pi-cr-vars.yaml` |
| `pjobs/pi-letaicode-pi-cr-job.yaml` | `pjobs/pi-auto-rename-pi-cr-job.yaml` |

本机修改 1 个文件：

- `~/.config/systemd/user/zima-webhook.service`：ExecStart 末尾追加 `--pjob pi-letaicode-pi-cr-job --repo zhuxixi/pi-letaicode`（先备份为 `zima-webhook.service.bak-20261206`）。

GitHub 侧（`zhuxixi/pi-letaicode`）新增：

- 1 个 webhook（smee 通道 + 现有 secret，事件 `pull_request`）
- 2 个标签：`zima:needs-review`（#FBCA04）、`zima:needs-fix`（#CF222E）

## Reuse

- 模板：`~/.zima/configs/{agents,workflows,variables,pjobs}/pi-auto-rename-pi-cr-*.yaml`，字段完全一致，只需替换仓库短名。派生命令：

  ```bash
  cd ~/.zima/configs
  for f in agents/pi-auto-rename-pi-cr-agent.yaml workflows/pi-auto-rename-pi-cr-workflow.yaml \
           variables/pi-auto-rename-pi-cr-vars.yaml pjobs/pi-auto-rename-pi-cr-job.yaml; do
    dst="${f/pi-auto-rename/pi-letaicode}"
    sed -e 's/pi-auto-rename/pi-letaicode/g' -e 's/Pi-Auto-Rename/Pi-Letaicode/g' "$f" > "$dst"
    diff "$f" "$dst" || true
  done
  ```

  两条 `s///g` 会同时命中 code、name、`forWorkflow` 引用、`repo: zhuxixi/pi-letaicode`、`workDir: /home/elling/git-repo/github/pi-letaicode`；`diff` 输出应只有这几处差异。
- 共享 env：`envs/pi-cr-model-tiers.yaml`（`PI_CR_FAST_MODEL=glm-5.3-flash` / `PI_CR_STRONG_MODEL=glm-5.4`），pjob 的 `env: pi-cr-model-tiers` 直接复用，不新建。
- 共享 smee 通道与 secret：`https://smee.io/YLZzBRxlywCw5L13`、`~/.zima/configs/webhook.secret`（600 权限，只在命令里 `$(cat …)` 引用，不回显）。
- 共享 skill：`github-code-review-batch`（本机位于 `~/git-repo/github/zima-blue-cli/pi/github-code-review-batch/`），CR 进程通过全局 skill 列表加载，无需在仓库内放置。
- 标签颜色/描述沿用 `zhuxixi/pi-statusbar` 现有值。

## Steps

- [x] **Step 1 — 派生四件套**：执行上面 Reuse 里的 sed 循环，生成 4 个 `pi-letaicode-pi-cr-*` 文件，用 `diff` 确认只有仓库名差异。
- [x] **Step 2 — 校验四件套**：
  - `zima pjob validate pi-letaicode-pi-cr-job --check-render --check-workdir`
  - `zima agent test pi-letaicode-pi-cr-agent`（预览将执行的 pi 命令，不真跑）
  - `zima pjob show pi-letaicode-pi-cr-job`：确认 Agent/Workflow/Variable/Env 四个引用、`Work Dir: /home/elling/git-repo/github/pi-letaicode`、`Timeout: 1800s`、postExec 成功摘 `needs-review` / 失败打 `needs-fix`。
- [x] **Step 3 — 建标签（先建后打）**：
  ```bash
  gh label create "zima:needs-review" --repo zhuxixi/pi-letaicode --color FBCA04 --description "Trigger Zima dual-bot code review"
  gh label create "zima:needs-fix"    --repo zhuxixi/pi-letaicode --color CF222E --description "CR 发现问题，需要修复"
  ```
- [x] **Step 4 — 追加 webhook 路由**：备份 unit 文件后，在 ExecStart 的 `--pjob pi-auto-rename-pi-cr-job --repo zhuxixi/pi-auto-rename` 之后追加 `--pjob pi-letaicode-pi-cr-job --repo zhuxixi/pi-letaicode`，其他内容不动。
- [x] **Step 5 — 排空后重启 webhook 服务**：
  - 排空检查：`pgrep -f "[z]ima.execution.background_runner" || echo "no inflight"`（方括号写法防 pgrep 自匹配）。有 in-flight 则每 30s 轮询，上限 15 分钟；超时则停下来问你，不强行重启。
  - `systemctl --user daemon-reload && systemctl --user restart zima-webhook`
  - `systemctl --user show zima-webhook -p ExecStart` 确认新路由在；`journalctl --user -u zima-webhook --since '2 min ago'` 确认 smee 已连上（重启后 ~1s 内的 DNS 抖动属已知现象，约 10 分钟内自愈）。
- [x] **Step 6 — 建 GitHub webhook**：
  ```bash
  gh api repos/zhuxixi/pi-letaicode/hooks \
    -f name=web -F active=true \
    -f "config[url]=https://smee.io/YLZzBRxlywCw5L13" \
    -f "config[content_type]=json" \
    -f "config[secret]=$(cat ~/.zima/configs/webhook.secret)" \
    -F "events[]=pull_request"
  ```
  回查只取安全字段：`gh api repos/zhuxixi/pi-letaicode/hooks --jq '.[] | {id,active,events,url:.config.url}'`。建完 GitHub 会立刻发一个 `ping`，`journalctl --user -u zima-webhook` 应能看到收到。
- [ ] **Step 7 — 端到端验收**：见 Verification。（待办：仓库当时 0 个 open PR，验收推迟到下一个 PR。）

## Verification

静态校验（Step 2）通过即说明四件套引用链、模板渲染、workDir 都正确。服务重启后用 `systemctl --user show zima-webhook -p ExecStart` 和 journal 确认路由与 smee 连接。webhook 建完后用 journal 里的 `ping` 事件确认 GitHub → smee → 本机这段通了。

端到端需要一个真实 PR（当前仓库 0 个 open PR，issue #8「curl-backed transport」大概率很快产生 PR）：

1. `gh pr edit <n> --repo zhuxixi/pi-letaicode --add-label zima:needs-review`
2. 几秒内 `zima pjob ps` 出现 `pi-letaicode-pi-cr-job`；`zima pjob status pi-letaicode-pi-cr-job` 可跟进度。
3. 约 8–10 分钟后 PR 出现带 `pi-cr-meta` 的审查评论；标签按结论流转：无问题→`needs-review` 被摘；有问题→出现 `zima:needs-fix` 且 `needs-review` 被摘。
4. 若 journal 无触发记录，不要直接判定失败——先用 `zima pjob ps` + `zima pjob status` 双确认（smee DNS 抖动期间 daemon 兜底可能已拾起）。

可选（需要你额外点头，因为会动仓库）：不想等真实 PR 的话，开一个只改 README 一个标点的分支 + draft PR 做验收，验完关 PR、删分支。

## 影响与风险

- **可逆**：4 个新 YAML 删掉即可；unit 有 `.bak` 备份可还原；webhook 记 id 后 `gh api -X DELETE`；标签 `gh label remove`（打过的 PR 先摘）。
- **重启 webhook 的连坐风险**：`systemctl --user restart` 默认 `KillMode=control-group`，会杀掉同 cgroup 内正在跑的任何 CR PJob（含其他 9 个仓库的），所以 Step 5 必须先排空。被杀的 job 不会自动重触发，需人工 remove+add 标签。当前 `zima pjob ps` 为空。
- **成本**：每个被审查的 PR 消耗一轮 glm-5.4（外层）+ glm-5.3-flash（内层 fast checker）调用，与其他仓库一致。
- **仓库本地副本**：workDir 指向 `/home/elling/git-repo/github/pi-letaicode`（当前 main 干净、与 origin 同步）。CR 用 `gh pr diff` 取 diff，不会 checkout PR 分支，不会动你的工作区。
- **审查覆盖面**：该仓库没有 `CLAUDE.md` / `AGENTS.md`，按 skill 的 edge-case 规则只会跑 bug scanner 和 logic analyzer，不做规范合规检查。

## 做完后的状态

`zhuxixi/pi-letaicode` 成为 webhook 路由的第 10 个仓库：任意 PR 打 `zima:needs-review` 即自动审查并流转标签，行为与其他 9 个仓库完全一致。

## 明确不在本方案内（需要你单独决定）

- **workflow 模板里的失效脚本路径**：模板写的是 `~/.pi/agent/skills/github-code-review-batch/scripts/render_status_report.py`，本机不存在，实际脚本在 `~/git-repo/github/zima-blue-cli/pi/github-code-review-batch/scripts/`。模板有手写 XML 兜底，CR 仍能出结论；且 9 个仓库共用同一句模板，改的话应统一改，不在本次范围。
- **给 pi-letaicode 补 `AGENTS.md`**：有了之后 CR 才会做规范合规检查；属于仓库内容变更，不在本次范围。
- **验收用的测试 PR**：见 Verification 可选项。

## 执行记录（2026-12-06）

- Step 1–6 已按本文顺序完成：四件套 → 标签 → systemd 路由 → 重启 → webhook。
- `zima pjob validate pi-letaicode-pi-cr-job --check-render --check-workdir` → valid；`zima agent test` 预览命令为 `pi -p --provider zai-coding-cn --model glm-5.4 --thinking max --mode text`。
- unit 备份：`~/.config/systemd/user/zima-webhook.service.bak-20261206`；重启前排空检查为 no inflight，重启后服务 active，smee 已连接。
- GitHub webhook id `721344018`（`pull_request`，smee 通道，content_type json）；创建后的 `ping` 于 15:49:24 到达本机，GitHub 投递日志 200 OK。
- Step 7 待办：仓库当时 0 个 open PR，端到端验收推迟到下一个 PR，打 `zima:needs-review` 即可触发。

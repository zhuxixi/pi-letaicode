# 根因报告与设计 — issue #2：`<thinking>` 进度摘要泄漏进正文

Drafted: deepseek/deepseek-flash (selected) · deepseek/deepseek-flash (physical) @ 2026-12-03T22:55:33+08:00
Revised: deepseek/deepseek-flash (selected) · deepseek/deepseek-flash (physical) @ 2026-12-03T23:20:00+08:00（R1-G1..G4、R1-D1..D6 处置）
Revised: deepseek/deepseek-flash (selected) · deepseek/deepseek-flash (physical) @ 2026-12-03T23:50:00+08:00（R2-G1、R2-D1..D8 处置）
Revised: deepseek/deepseek-flash (selected) · deepseek/deepseek-flash (physical) @ 2026-12-04T00:05:00+08:00（R3-G1、R3-D1..D8 处置）
Revised: deepseek/deepseek-flash (selected) · deepseek/deepseek-flash (physical) @ 2026-12-04T00:35:00+08:00（收敛后细化 R4-D1/D2 处置，不影响已收敛结论）

Issue: https://github.com/zhuxixi/pi-letaicode/issues/2
Repo: `/home/elling/work/git-repo/pi-letaicode` (pi-letaicode 0.2.0)
Scope of this session: 设计到 spec 收敛为止（授权 `stepwise`，不实现、不开 PR）。

## 1. 现象

使用 `letaicode-codex` / `gpt-6.2-sol` 时，助手可见正文偶尔以字面 `<thinking>**…**</thinking>` 开
头，其后才是真正的回答。泄漏文本与同一消息的结构化 thinking 块内容**不同**，说明它是模型额
外生成的进度摘要，而不是 reasoning 字段错位。

## 2. 根因

**根因是模型把进度摘要写进了 `choices[].delta.content`；链路上四层都没有剥离标签的能力，
标签因此原样成为正文，并随共享的 partial 消息对象进入下一轮模型上下文。**

逐层证据（Pi 1.8.0 / pi-letaicode 0.2.0，本机 Linux，relay 模式）：

| 层 | 行为 | 定位 |
|---|---|---|
| 网关 | `<thinking>` 出现在 `delta.content` | 定向探针：要求模型输出 `<thinking>**Probe**</thinking> done`，content 拼接结果逐字含标签 |
| relay | 字节透传，不解析 JSON、不改写 body | `relay/relay.py:30` `SKIP_HEADERS`、`relay/relay.py:57` `_forward()`、`relay/relay.py:115,156` `read1` 直写 |
| pi 解析 | `reasoning_content/reasoning/reasoning_text` → thinking 块；`content` → text 块，无标签剥离 | `pi-coding-agent@1.8.0 dist/bundle/chunks/openai-completions-*.js`（`OPENAI_COMPLETIONS_REASONING_FIELDS`） |
| 扩展 | 只有 catalog / provider 注册 / relay 管理，无内容清洗 | `src/index.ts:61` `registerProvider`、`src/catalog.ts:71-72` 仅默认值 |

复现状态：本机 4 次构造请求（1 次首轮工具调用 + 3 次 tool-result 回灌）**未触发**泄漏，且全程
没有 `reasoning_content` 字段；issue 原文的 macOS/1.7.0 会话是真实触发记录。结论：**低频、
provider 侧触发**，客户端无法预测何时发生，只能做输出契约归一。

上游先例支持「不该等上游修」：earendil-works/pi#9554、#7155 均以 `no-action` 关闭，理由同属
provider 偏差。

## 3. 设计目标与非目标

**目标**：任何 `letaicode-*` 模型返回的助手消息中，位于**消息第一个文本块开头**的
`<thinking>…</thinking>` 块不进入可见正文、不进入 `session.jsonl`、也不进入下一轮模型上下文；
结构化 thinking 块保持不变。

**非目标**：
- 不改网关、不要求站点修改；不推动 pi 上游。
- 不处理正文中段出现的 `<thinking>` 字面文本（那是用户/模型有意内容，剥离会破坏语义）。
- 不合并或去重「不带标签的进度摘要」。
- 不改 relay 的字节透传特性（见 §4 备选 C 的否决理由）。
- 不把捕获文本改路由成 reasoning/thinking 块（见 §4.3 的取舍记录）。

## 4. 方案与决策

### 4.1 方案 A′（采纳）：保留 legacy 注册 + `streamSimple` 覆盖

`src/index.ts:61` 的 `pi.registerProvider(id, {...})` 维持现有 legacy `ProviderConfig` 形态（`baseUrl` /
`api: "openai-completions"` / `models` / `refreshModels` 都不动），只新增一个字段：

```ts
streamSimple: wrapStreamSimple(openAICompletionsApi().streamSimple)
```

依据（已对磁盘核实）：
- `pi-coding-agent@1.8.0 dist/core/provider-composer.d.ts:55` 的 `ProviderConfigInput` 原生含
  `streamSimple?: (model, context, options) => AssistantMessageEventStream`。
- 运行时 composer 优先走扩展实现：`extension?.streamSimple && model.api === extension.api` 成立即
  `return extension.streamSimple(model, context, options)`（`dist/bundle/chunks/chunk-6FED4JSS.js`），
  且该分支不看 simple 标志，**`stream` 与 `streamSimple` 两路都被拦截**。
- agent 主循环默认 `streamFunction` 即 compat 的 `streamSimple`（`dist/core/agent-session.js`），所以
  实际有效路径被覆盖。
- `openAICompletionsApi()` 由 `@earendil-works/pi-ai/compat` 导出（`dist/api/openai-completions.lazy.d.ts`），
  且该 specifier 在扩展加载别名表内（`dist/core/extensions/loader.js`），无需新增运行时依赖。

选择理由（对比完整性）：不必迁移为完整 `Provider`，因此**保持现有隐式凭据解析**（`pi auth login`
写入 `~/.pi/agent/auth.json` 的 key 继续生效），不需要任何 spike 去验证 auth；也不引入 `relay` 内
JSON 解析，`LETAICODE_DIRECT=1` 与 relay 模式行为一致。

### 4.2 方案 A（否决）：迁移为完整 Provider

把注册改成完整 `Provider`（`auth` + `getModels` + `stream`/`streamSimple`）也能达到同样效果，但
需要自建凭据解析、且 auth 细节需 spike 验证；相比 A′ 收益为零、风险更高。否决。

### 4.3 方案 B（否决）：把捕获文本改路由为 reasoning

issue 原文优先建议「改路由为 `reasoning_content`」。否决理由：包装层需要伪造 thinking 事件与
签名，而 pi 会把这些内容回灌给模型（`requiresReasoningContentOnAssistantMessages` 路径），可能诱导
模型继续模仿该文体；且当前网关的 reasoning_content 恒空（本轮 4 次探针实测），伪造与真实流量
无法区分，排障成本高。**改用剥离，并把选择记录在此**（对应 R1-D5）。

### 4.4 方案 C（否决）：relay 内 SSE 归一

`LETAICODE_DIRECT=1` 时绕过 relay，保证边界分裂；且 relay 当前安全属性是「字节透传、不解析
JSON」，引入解析会把回归风险扩散到所有模型。否决。

### 4.5 方案 D（否决）：`markdownTransformer` 显示层剥离

文档明确该钩子是 display-only（会话与模型上下文保留原文），问题未解决。否决。

### 4.6 方案 E（并行，不作为交付）：向站点反馈

网关若在模型提示词层面收敛输出格式更彻底；属外部依赖，不阻塞本设计。

### 4.7 运行时逃生舱

新增环境变量 `LETAICODE_KEEP_THINKING_TAGS=1`：设置后包装层直通（不做任何改写），用于取证、上报
站点或排查过滤误伤（对应 R1-D5 的可运维性诉求）。默认关闭该变量即生效过滤。

## 5. 组件契约

### 5.1 `ThinkingTagFilter`（新文件 `src/normalize.ts`，纯状态机）

```ts
export interface FilterResult { text: string; swallowed: boolean }
export class ThinkingTagFilter {
  feed(delta: string): FilterResult;
  endBlock(): string;   // 终止判定期，返回尚未吐出的缓冲原文（可能为空）
  flush(): string;      // 流终止且未收到 endBlock 时吐出残余（防御路径）
}
```

行为契约：
1. **判定期**：只在「消息的第一个文本块」开头起效。判定期内允许前导空白（`\s`）。
2. 识别 `<thinking>`（大小写不敏感、无属性形式）到匹配的 `</thinking>`（大小写不敏感），块内文本全部丢弃；
   允许开头连续多个标签块（循环丢弃）。
3. 标签跨 `feed` 边界切开时必须正确处理（跨调用保持状态）。
4. **判定期终止条件（三选一，先发生者生效）**：
   - 遇到第一个非标签、非空白字符（此时该字符及其后内容直通）；
   - 收到 `text_end`（调用方调用 `endBlock()`）；
   - 收到 `toolcall_start` 时**尚未收到任何 `text_delta`** → 调用方调用 `endBlock()`（工具先行的消息不做头部剥离；该判据与 §5.2 的 toolcall 行完全一致，`text_start` 本身不算增量）。
   `thinking_*` 事件**不**终止判定期（本 provider 常态先有 reasoning、后有正文）。
5. **缓冲上限** `MAX_HEADER_BUFFER = 4096`：判定期内累计缓冲超过上限仍未闭合，立即把缓冲原文经
   `feed` 的返回值吐出并终止判定期；`endBlock()` / `flush()` 只返回剩余未吐出内容。所有返回值拼接
   必须等于原文（不丢字、不重复）。
6. 判定期结束后，后续增量**完全直通**，不做任何改写。
7. `endBlock()` 幂等：判定期已终止时返回空串；`flush()` 在 `endBlock()` 之后同样返回空串。

### 5.2 流包装（`src/provider.ts`）

```ts
export function wrapStreamSimple(inner: ProviderStreams["streamSimple"]): ProviderStreams["streamSimple"];
```

契约（事件按 `@earendil-works/pi-ai` 的 `AssistantMessageEvent` 联合类型 `dist/types.d.ts` 逐类处置）：

| 事件 | 处置 |
|---|---|
| `start` | 直通；为本条消息新建 `ThinkingTagFilter`，并记录将要就地改写的消息对象（`event.partial`） |
| `text_start` | 直通；标记进入第一个文本块 |
| `text_delta` | 经 filter 处理：丢弃的部分不进 delta，保留部分作为新的 `text_delta` 增量转发，并**就地**写入该消息对象的对应文本块（与 `partial` 同一引用） |
| `text_end` | **先**调用 `filter.endBlock()` 把残余并入净化文本，再把该事件携带的**权威全量 content** 替换为净化后全文（含残余）转发。禁止在 `text_end` 之后再补发 `text_delta`——pi-ai 协议钉死块只能经 `*_delta` 增长到 `*_end`（`dist/types.d.ts`） |
| `thinking_start` / `thinking_delta` / `thinking_end` | 原样转发，且**不**终止判定期 |
| `toolcall_start` / `toolcall_delta` / `toolcall_end` | 原样转发；若此刻尚未收到任何 `text_delta`（仅 `text_start` 不算），调用 `filter.endBlock()` 终止判定期 |
| `done` | 不补发任何增量（真实适配器必定先发过 `text_end`）。仅当某文本块从未收到 `text_end`（防御路径）才调用 `flush()` 并把残余并入该块。转发前把 `done.message` 的全部 text 块替换为净化后文本，其余字段（usage、stopReason、thinking/toolCall 块）原样 |
| `error` | 原样转发（不伪装成成功）；事件形状是 `{ type:"error", reason, error: AssistantMessage }`，对 **`event.error`** 消息的 text 块应用净化后文本（不存在 `.message` / `.partial` 字段） |

附加约束：
- **采用就地改写策略**：`partial` 是**共享可变对象**（`pi-ai dist/types.d.ts` 注明不是事件时快照，
  `pi-agent-core dist/agent-loop.js` 会把它送进下一轮上下文）。包装层直接就地改写该消息对象的 text
  块，使 `partial` / `text_end.content` / `done.message` / `error.error` 天然一致；这**有意变异 inner
  对象**，是本设计的显式选择（替代方案「维护全块镜像副本」需要同步 text/thinking/toolCall，复杂度更高）。
- 因此「原样转发」的准确含义是：**载荷字段（`type`、`contentIndex`、`delta`、`content`、`toolCall`、
  `reason`、`usage`、`stopReason`）不变**，被改写的只有消息对象 text 块里的标签文本。
- 包装层不得吞异常：`inner` 抛出时原样抛出。
- 逐条 assistant 消息独立：一条消息一个 filter 实例，`done`/`error` 后重置。

## 6. 验收矩阵

| ID | 功能点 | 验收方式 | 具体验证 | 通过标准 |
|----|--------|----------|----------|----------|
| A1 | 首部单标签剥离（含大小写不敏感） | 自动化（unit） | `node --experimental-strip-types --test src/normalize.test.ts` | `feed("<thinking>")`→`feed("**X**</thinking>")`→`feed(" done")` 累计输出 `" done"`，`swallowed=true`；另加 `<Thinking>…</THINKING>ok` 输出 `ok` |
| A2 | 标签跨分片（含跨块时序） | 自动化（unit） | 同上 | 逐片喂入 `<thi`/`nking>`/…/`</thi`/`nking>` 输出无标签片段；另加 `endBlock()` 后喂 `hello <thinking>x</thinking>` 必须原样输出 |
| A3 | 连续多标签 | 自动化（unit） | 同上 | `<thinking>a</thinking><thinking>b</thinking>ok` → `ok` |
| A4 | 正文中段不误伤 | 自动化（unit） | 同上 | 先喂 `hello `（终止判定期），再喂 `<thinking>x</thinking>` → 原样输出 |
| A5 | 未闭合标签失败分支 | 自动化（unit） | 同上 | 喂 `"<thinking>"+"a"*5000`：各次 `feed` 返回值 + `endBlock()` + `flush()` 拼接**等于全部原文**，不抛异常、不丢字；`endBlock()` 之后的 `flush()` 为空串；**再次调用 `endBlock()` 也返回空串**（幂等） |
| A6 | 空增量与纯空白 | 自动化（unit） | 同上 | `feed("")`、`feed("\n ")` 不改变状态，随后仍能正常剥离 |
| A7 | 流包装净化完整消息 | 自动化（unit，合成事件流） | `node --experimental-strip-types --test src/provider.test.ts` | 六个合成流用例全部通过：①普通泄漏流 ②整条仅标签 ③未闭合标签 ④thinking 先行再正文 ⑤缺 `text_end` 的防御路径（start→text_start→text_delta(未闭合标签)→done，断言 done 前把残余并入该块且序列合法）⑥同一 wrap 函数连续两条消息（第二条带头部标签，断言无跨消息状态串扰）。每例断言：无 `text_end` 之后的 `text_delta`、`text_end.content` 与 `done.message` 的 text 块不含标签、thinking/toolCall/usage/stopReason 不变 |
| A8 | 工具先行消息不误伤 | 自动化（unit，合成事件流） | 同上 | 先发 `toolcall_start`→`toolcall_end`，再发 `text_delta` `"讨论 <thinking> 用法"` → 输出原样；另加交错用例 `text_start`→（无 delta）→`toolcall_start`：按统一判据（未收到任何 `text_delta` 即终止）处理，后续文本不被剥离 |
| A9 | 包装层异常与 error 事件 | 自动化（unit） | 同上 | 内层抛错时外层抛出同一错误对象；流以 `error` 事件终止时，`event.error` 的 text 块已净化、`reason` 不被伪装 |
| A10 | 类型与导入可静态校验 | 自动化（static） | `npx tsc --noEmit -p tsconfig.json`（**待新增**：tsconfig + devDependency `typescript`、`@earendil-works/pi-coding-agent@1.8.0`、`@earendil-works/pi-ai@1.8.0`，并开启 `allowImportingTsExtensions`、`moduleResolution: bundler`、`noEmit`） | 0 error |
| A11 | 扩展仍可被 pi 加载 | 自动化（integration，进程级冒烟） | `printf '%s\n' '{"id":"c","type":"prompt","message":"/letaicode-relay status"}' \| env -u LETAICODE_DIRECT timeout 60 pi --mode rpc --no-session \| jq -r 'select(.command=="prompt") \| .data.disposition'` | 输出 `handled`（命令只在非 DIRECT 分支注册；`env -u` 必须包住 **pi 侧**，包住 `printf` 无效） |
| A12a | 含标签流量被正确剥离（可重放） | 自动化（integration，注入 fetch） | 优先用 §2 定向探针提示词录制含 `<thinking>` 的 SSE 固化为 `test/fixtures/leak.sse`（**录制尝试 ≤5 次**）；若仍未复现，改为按探针观测形态手写合成 fixture（`delta.content` 逐字含标签），断言不因来源而放宽。通过 `openAICompletionsApi().streamSimple(model, context, { fetch })` 注入该 SSE，再套包装层 | 最终 `done.message` 无标签；thinking 块数量与 fixture 一致；剥离块之外逐字相等 |
| A12b | 干净流量不被凭空改写 | 自动化（integration，注入 fetch） | 同机制注入 `test/fixtures/clean.sse` | 输出与输入逐字相等 |
| A13 | 逃生舱开关 | 自动化（unit，合成事件流） | `node --experimental-strip-types --test src/provider.test.ts` | `wrapStreamSimple` **每次调用时**读 `process.env.LETAICODE_KEEP_THINKING_TAGS`；设为 `1` 时同一泄漏流输出原文（逐字等于 inner），不设时按 A7 剥离 |
| U1 | 真实交互会话不泄漏 | 用户实测 | **前置**：`git pull`；worktree 场景下把 `~/.pi/agent/extensions/pi-letaicode` 软链改指 worktree，或用 `pi -e <worktree>` 启动（否则验到旧代码）。然后新开 pi 会话，`/model` 选 `letaicode-codex/gpt-6.2-sol:xhigh`，连续 ≥20 轮含工具调用的任务；结束后在 `~/.pi/agent/sessions/` 对应 cwd 目录的最新 `.jsonl` 上执行 `rg -c '<thinking>'` | **仅统计 `role:"assistant"` 的条目**，其中 `type:"text"` 的块里出现字面 `<thinking>` 的数量为 0（user / toolResult 条目的 text 块不计，避免粘贴 issue 原文造成假阳性）；若会话存在 `reasoning_content` 流量，其 `type:"thinking"` 块必须原样保留（无该流量则本条不适用） |
| U2 | 直连模式同样不泄漏 | 用户实测 | **前置**：同 U1 的 `git pull` / 软链改指；再以 `LETAICODE_DIRECT=1` 发一次最小请求确认网关可达；可达则重跑 **U1 的同一批任务** | 同 U1；若被 Cloudflare WAF 拒绝（README 记载的已知情形），本条记为**不适用**并记录错误原文，不视为失败 |

失败分支覆盖：A5（未闭合）、A7-⑤（缺 text_end 防御路径）、A8（工具先行/交错）、A9（上游异常与 error 事件）、A12b（干净流量不得被改）。

## 7. 可测性拆分设计

| 单元 | 类型 | 副作用 | 测试方式 |
|---|---|---|---|
| `ThinkingTagFilter.feed/endBlock/flush` | 纯状态机，无 I/O | 无 | 直接构造字符串序列断言（A1–A6） |
| `wrapStreamSimple` | 适配器，依赖注入 `inner` | 无（不碰网络；仅在调用时读一次 `process.env`） | 合成 `AssistantMessageEventStream` 注入，断言事件序列（A7、A8、A9、A13）。运行时构造器从别名表内的 `@earendil-works/pi-ai/compat` 导入（`createAssistantMessageEventStream`）；测试侧若要 `@earendil-works/pi-ai/utils/event-stream`，必须写全 scope，且仅限测试 |
| `openAICompletionsApi().streamSimple` + 注入 `fetch` | 真实解析路径，假网络 | 有 I/O 边界，通过 `fetch` 注入隔离 | fixture 回放（A12a、A12b） |
| provider 注册 | pi 运行时 | 有 | 进程级冒烟（A11） |

测试边界：**标签判定必须全部落在 `src/normalize.ts` 的纯函数里**；`src/provider.ts` 只做事件转发、消息
就地改写、环境开关与生命周期。实现阶段不得把标签判定内联进 `wrapStreamSimple`，否则 A1–A6 的纯函数
测试失效；反之环境变量读取**不得**下沉到 `ThinkingTagFilter`（否则破坏其「无副作用」边界）。

## 8. 部署与执行路径

- 扩展以 `~/.pi/agent/extensions/pi-letaicode` 软链加载仓库根；`package.json` 的
  `pi.extensions: ["./src/index.ts"]` 决定入口，新增 `src/normalize.ts`、`src/provider.ts` 无需改加载配置。
- 验收前必须 `git pull`；若在 worktree 内实现，需把软链临时指向 worktree 或用 `pi -e <worktree>` 冒烟，
  否则会验到旧代码——U1/U2 步骤必须包含该前置。
- `@earendil-works/pi-ai/compat` 由 pi 加载期别名解析，**不增加扩展运行时依赖**；但 A7–A9、A12a/b、A13
  的测试进程要解析 `@earendil-works/pi-ai`（运行时导出），A10 要解析两个 `@earendil-works/*` 类型包，
  因此验收前置是 **先在仓库根执行 `npm install`**（安装 devDependencies；仓内目前无 node_modules）。
  这些包仅存在于 devDependencies，不进入扩展运行时。
- `--experimental-strip-types` 需 Node ≥ 22.6（本机 v22.23.4 满足）。

## 9. 风险与回滚

| 风险 | 处理 |
|---|---|
| 包装层破坏 toolcall / thinking 事件 | A7、A8 断言非文本事件逐字相等；U1 覆盖工具轮次 |
| 只改 `delta` 而漏改 `text_end`/`done.message`/`partial` | §5.2 逐事件表格 + A7 三项断言（R1-G1 的直接防线） |
| 过度剥离（误伤中段标签） | 判定期三选一终止条件 + A4、A8 |
| 未闭合标签卡流 | `MAX_HEADER_BUFFER` + `flush`，A5 断言不丢字 |
| 过滤误伤真实内容 | `LETAICODE_KEEP_THINKING_TAGS=1` 逃生舱（A13） |
| 回滚 | **运行时行为回滚**：删 `src/index.ts` 的 `streamSimple` 字段即可恢复原状，relay 与字节透传不受影响。**完整 diff footprint**：`src/index.ts`（注册段）、`src/normalize.ts`、`src/provider.ts`、`src/*.test.ts`、`test/fixtures/*.sse`、`tsconfig.json`、`package.json`（devDependencies + scripts）、`README.md`（Environment variables 表新增 `LETAICODE_KEEP_THINKING_TAGS` 一行——该表是仓内既有 `LETAICODE_*` 的文档契约，新变量必须入册）。测试与类型基础设施属惰性资产，行为回滚时可保留 |

## 10. 开放问题

1. `<thinking ...>` 带属性、`<THINKING>` 大小写、自闭合形式：本 spec 只承诺大小写不敏感与无属性
   形式；真实会话出现变体时按新证据扩展 A1–A3。
2. A12a 的 fixture 优先真实录制；**录制 ≤5 次仍未复现时允许按探针形态手写合成 fixture**（A12a 已写明）。
   若站点改模型行为导致 fixture 过期，需同时更新 fixture 与断言（不得为让测试通过而改断言）。

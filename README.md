# hindsight-dsh

## Verification snapshot (2026-12-18)

The implementation tested here is commit `c7d80c1` on `feat/session-attention-mvp`.
Subsequent documentation-only commits do not imply a new implementation run.
[GitHub Actions passed for that commit](https://github.com/jiangdaxia-AI/hindsight-dsh/actions/runs/50354954439).

| Layer | Observed result | What it establishes |
|---|---|---|
| Full regression suite | **1,548 tests / 135 files passed** | Current implementation regressions; not semantic quality |
| TypeScript, runtime inventory, build, package contract | **Passed**, 113 runtime files | Type/build/import and packaging checks |
| Bundled host boundary scenarios | Legacy **21/21**, semantic mock **22/22**, embedding-503 fallback **22/22** | Capture, single-flight, durable admission, recovery and ID dedup with intercepted HTTP |
| Selected integrations | **205/205** in 10 files | Public session/storage/LLM-adapter paths and rendered settings; overlaps the full suite |
| Fixed adversarial / seeded lifecycle checks | **9/9**, **90/90** episodes; 2,160 event operations | Query/depth repeat suppression, safe fallback, source/provenance bounds; physical concurrency stayed 1 |
| Restored synthetic result receipts | **90 admissions, 0 duplicate delivered IDs** | Dedup at the actual durable-admission boundary, not uniqueness of per-search receipts |

Do **not** add these different, overlapping units into a count of independent E2E
or semantic tests. Host scenarios use synthetic sessions and intercepted HTTP;
selected integration tests use public runtime classes and temporary storage with a
fake model adapter. Two initial harness errors were preserved separately: an
esbuild path-resolution error before execution, and an incorrect assumption that
pending per-search receipts must have globally unique fact IDs. The corrected
property test checks exactly-once durable admission instead; no production fix
was made to satisfy either harness error.

### Small fixed quality comparison

A predeclared synthetic fixture was rerun on this exact implementation: last-10
context versus Session Attention (`maxEntries=256`, `focusEntries=3`,
`selectedEntries=12`), both with a 2,000-code-point query cap. The existing
`qwen3-embedding-0.6b-q8` endpoint processed **10 calls / 140 texts**, all successful;
no test facts were retained in a personal bank. Reranking remained **off**.

| Measure | Last-10 baseline | Session Attention |
|---|---:|---:|
| Required context facets present | 13/25 | 25/25 |
| Whole latest user retained | 9/10 cases | 10/10 cases |
| Unrelated/superseded source occurrences admitted | 63/85 | 60/94 |
| Complete answers on four fixed pairs | 2/4 | 4/4 |
| Common factual answer facets, independently reviewed | 6/10 | 10/10 |

Eight valid answers were generated in independent answer-only sessions using the
same configured model route, with no observed hallucination, wrong-source
citation, permission reversal or endorsement of unrelated facts. Two initial
inputs exceeded a tool's per-line read limit; those outputs were preserved and
excluded, then corrected with the same logical input in the same sessions. This
is **eight model sessions plus two transport corrections**, not eight pristine
single-request samples. Backend identity, temperature and exact provider request
count were not controlled. The label-masked reviewer used a predeclared rubric;
content differences can reveal the method, so this is not a robust blinded trial.

The useful gains were recovery of distant GPU details and batch/context values
after a long assistant tail. Topic-switch and late-correction answers tied.
Late-correction answers in both arms correctly rejected the obsolete deployment
approval. Both GPU answers correctly
left framework feasibility unknown because the fixture did not establish it.

**This is synthetic context-to-answer evidence, not native Hindsight retrieval
accuracy, representative production quality, or isolated proof that embeddings
caused the gain.** Policies differ in window size and packing. Contamination is
still high: the current selector can include old approvals and former-topic
content even when final answers ignore them. No universal cross-project,
coreference, consent or supersession understanding is claimed.

A separate 72-scenario design matrix received **526 offline integrity/design
checks**, with ten design limitations recorded, including an invalid expanded
permission-boundary gold, incomplete sweep budgets and provenance/metric caveats.
**Zero of those 72 semantic scenarios were executed.** Optional extra train
expansions were not run because their 418-text minimum exceeded the 400-text cap;
they must not be reported as passed. Timeouts and HTTP/durability failures measure
availability and remain separate from relevance scores.

### Performance scope

On the fixed ten-case current-code sample, cold selection median was about **253 ms**
and warmed selection **0.57 ms**, with **zero extra embedding calls** on warm
repeats. A separate current-selector CPU probe with mocked 1,024-dimensional
vectors measured warm medians of **0.16 / 0.43 / 2.61 / 5.20 ms** for
12 / 64 / 256 / 512 candidates. Those mock-vector CPU measurements are **not**
embedding service latency, production p95 or a worst-case event-loop guarantee.
An earlier real-embedding cold-cache benchmark belongs to an earlier selector
revision and must not be presented as a fresh end-to-end measurement here.

### Reproduce repository checks

```sh
pnpm install --frozen-lockfile
pnpm run check-runtime
pnpm run typecheck
# Isolate the shared per-user Hindsight config from test fixtures.
TEST_DIR=$(mktemp -d)
printf '{}' > "${TEST_DIR:?}/config.json"
HINDSIGHT_CONFIG="${TEST_DIR:?}/config.json" pnpm test
pnpm run build
pnpm run check-contract
git diff --check
```

The external quality, property and matrix runs above were evaluation artifacts,
not extra fixtures silently bundled in the npm package. Reproducing semantic
results additionally requires the same frozen inputs, model route/settings and
source/provenance checks; the normal unit suite does not reproduce those numbers.

## Contextual automatic recall (opt-in)

### Session Attention MVP (opt-in)

`contextualAttentionEnabled: true` replaces last-N query selection with a bounded
semantic selection over the retained, permitted session journal. The journal and
its last-N viewer remain intact across turns. No extra LLM, learned attention
model, Hindsight bank, model deployment or memory post-filter is introduced.

The existing OpenAI-compatible embedding service is used directly. Defaults:

```json
{
  "contextualAttentionEnabled": false,
  "contextualAttentionEndpoint": "http://127.0.0.1:8891/v1",
  "contextualAttentionModel": "qwen3-embedding-0.6b-q8",
  "contextualAttentionTimeoutMs": 10000,
  "contextualAttentionMaxEntries": 256,
  "contextualAttentionFocusEntries": 3,
  "contextualAttentionSelectedEntries": 12
}
```

Optional `contextualAttentionApiKey` authenticates only to that endpoint. Configure
only a trusted endpoint: permitted dialogue text is sent there for embeddings.
The configured endpoint must be an HTTP(S) `/v1` base; redirects are rejected.
Enabling attention alone does not enable autorecall or its independent triggers.

All these settings are available in **Hindsight → Recall → Session Attention**:
selection controls (focus entries, selected entries, candidate history), followed by
connection controls (endpoint, model, timeout in milliseconds, optional secret API
key). The effective key's presence is shown without returning its value; leaving
the credential input blank preserves it. A stored profile key can be removed
explicitly. Disabled controls retain their settings.

The form and runtime share validation: `focus ≤ selected ≤ candidate history`.
Contradictory values are rejected, not silently clamped. A partial page override
is merged with file configuration before runtime cross-field validation. Saving
or resetting controls never starts a search. The existing last-N viewer is labelled
as the fallback buffer, not a preview of semantic selection. Score weights remain
algorithm constants, not tuning controls.

Selection combines cosine similarity to recent focus (cross attention), bounded
one-hop semantic neighbor propagation (self attention), and journal-order recency
(temporal attention). Only anchor-related semantic seeds may bridge to older
context; short text alone no longer boosts arbitrary predecessor messages. The
latest permitted user request is always an anchor, even after a long
assistant-only tail; with a one-entry cap that request wins. Assistant/tool progress
is secondary context rather than a replacement for human intent. Secondary focus
is not pinned: it must have semantic evidence rooted in the current anchor. The
selected-entry limit is an upper bound, not a quota; unrelated entries do not fill
unused slots. The 0.2 cosine/evidence gate is an engineering heuristic reused from
the graph-edge floor, not a calibrated relevance probability or scope detector. Final text stays
chronological and role-labelled. The latest user entry is included whole; when it
cannot fit, semantic recall abstains instead of silently removing its middle or
negation. Other human entries are whole, while assistant context uses complete
sentence/line units (at most 32 packing candidates per entry) and at most half the
code-point envelope. Decimal/model identifiers are not split at internal dots.
Participants and trigger renewal are computed from the **final bounded query**,
not all embedded candidates. Entry participation drives `newEntries` and renewal
thresholds; successful final wire snapshots plus ordered identities and effective
low/mid/high budget suppress exact equal/lower-depth repeats. A genuine configured
event can search a changed wire snapshot or upgrade low to high even with the same
identities. Configuration, timers and success alone never trigger retrieval. Old
journals without recorded depth conservatively suppress exact repeats without
inventing a historical budget. Selection remains heuristic, not entity resolution:
it does not invent an expanded question or guarantee the right topic.

Embedding preparation and recall share the session's single-flight lifecycle;
updates coalesce and late work never wakes the model. Vectors are cached in memory
per session engine and rebuilt after restart; original text remains in the durable
journal. At most 512 candidate entries, 16 focus entries, 4096 dimensions, 32 inputs
per HTTP batch and an 8 MiB streamed response are accepted. Selection has one total
timeout. Oversized input, invalid vectors, HTTP errors or timeouts produce a
content-free `attention fallback` diagnostic and use a bounded, model-free fallback.
This starts from last N permitted entries but replaces its oldest secondary entry
with the latest user if necessary. The user stays whole under both query bounds;
if it cannot fit, recall abstains. No-user fallback packs only whole entries or
complete units, rather than prefix truncating. Attention-disabled legacy last-N
behavior is unchanged. No automatic embedding retry runs without a new natural
recall event. The current
query bound can still remove older selected text; inspect actual query provenance
rather than assuming every selected/embedded entry reached Recall.

The read-only live viewer separates the last-N buffer from the actual latest
dispatched query and shows preparation/search/error state, empty versus stored
results, pending unique facts and durable admitted IDs. A started search with no
recorded success after restart is incomplete, not an actively running request.
Stored counts reflect the 4 KiB whole-fact result envelope, not raw server rows.
No fact text or embedding credentials enter these diagnostics; opening the viewer
never triggers retrieval, flushes storage or wakes the model. Inactive attention
settings remain editable so an invalid draft does not trap disabled controls.

The MVP does not alter durable result admission, fact-ID deduplication, manual
memory tools or existing banks. Semantic relevance and end-to-end answer quality
are not established by unit tests alone. Rollback: disable
`contextualAttentionEnabled`; no journal migration is required.

### Optional minimum final score (RRF trial)

`contextualMinFinalScoreEnabled` (default `false`) and `contextualMinFinalScore`
(default `0`, any finite nonnegative number) send native `min_scores.final` for
contextual autorecall. Explicit zero is preserved. This floor is independent of
`contextualMinRerankerScoreEnabled`; both can be combined, or omitted when off.
It does not change manual recall tools or toggle the backend reranker.

The final score reflects native ranking after fusion and any reranking/time
adjustments. It is **not a probability or a universal 0–1 scale**. When bank-level
reranking is disabled this is the native fused/final score; it is not guaranteed
to equal a raw RRF formula. A high score can still occur on an unrelated query,
so threshold tuning must use relevance-labelled positive and negative cases,
not assume that a value such as 0.5 means 50% confidence. Reranker disabling is
a separate native bank setting affecting every client of that shared bank.

### Optional minimum reranker score

The Autorecall tab exposes `contextualMinRerankerScoreEnabled` (default `false`)
and `contextualMinRerankerScore` (default `0`, finite range 0–1). When enabled,
contextual recall sends the native request-local `min_scores: { reranker: value }`;
when disabled it omits that filter, even if a threshold remains saved. Explicit
zero is valid. Manual recall tools and bank-wide configuration are unchanged.

The backend applies this inclusive (`>=`) floor after reranking and before output
limits. It is not a probability, final ranking score, or page-search score;
absolute scores are not calibrated across queries, and relevant facts can score
as low as 0.001. Native backend support is required: rank-position rerankers can
reject the option, and backend failover to a rank-based provider may ignore it.
The plugin does not retry an error with the filter silently removed. A successful
empty response still marks that query's participants searched; changing the
setting alone does not trigger a new search or refilter already pending results.

The **Autorecall** tab turns contextual automatic recall on: `contextualEnabled` is the master
switch (off by default), and eight independent triggers — new user text, new assistant text, new
tool title, first non-empty context, window renewal, new entries, step end, turn end — each carry
their own `off`/`low`/`mid`/`high` level, all off by default. Sources (`user_text`,
`assistant_text`, `tool_title`) only decide what enters the session buffer; enabling one never
requests a recall. Engineering starting defaults are 12 permitted entries across turns, a 2000
Unicode-code-point labelled query and all three sources admitted. These are implementation
defaults, not user-approved tuning recommendations.

Prerequisites: public DSH `sessions`, `sessionPersistence`, `storageDomain` and `tools` services,
a durable routed storage backend and a real session-history checkpoint writer. The domain API
acknowledges backend durability; missing routes or write errors are visible failures. JSON single
storage is exercised in fixtures, not installed or configured by this plugin. A positive history
flush is followed by exact sourced-message readback and durable sidecar ACK before model dispatch.
No extra session writer is created. A service disappearing must not silently restore legacy recall.

The journal stores permitted prose and short scoped tool summaries only. Terminal summaries use
`description`, never the command/title. Reasoning, tool arguments/results and injected memory are
excluded. One physical search runs at a time without turn abort; an empty successful response still
marks its actual final-query participants. Errors wait for a later permitted entry, never retry in
a timer loop. Late results survive the turn and are offered on the next natural model step; they
never wake a model. Deduplication uses backend/bank/fact ID only after durable admission; equal text
with different IDs remains distinct, while same-ID updates are suppressed after admission.

Operational limits: 8 MiB serialized sidecar per session, 64 MiB total open-unit quota, 64 staged
entries, 64 KiB permitted capture text and 4 KiB result JSON. Result capacity reserves conservative
delivery-control headroom before dispatch. Quota/capture gaps fail visibly rather than evicting
pending facts or ledger. These are not a total-process/HTTP-deserialization heap bound: the existing
client validates the parsed response, not a streaming HTTP body-size cap.

Namespace isolation assumes a fixed tenant for an endpoint and bank. Endpoint identity contains no
credential/token hash. Do not reuse the same endpoint/bank for a different tenant. No cross-process
writer safety or remote exactly-once consumption is promised. There is no supported automatic archive
sidecar-delete hook; disposal releases handles, not durable records. Compaction handling, semantic
or textual dedup, automatic topics, additional triggers and event-specific budgets remain deferred.
Diagnostics must remain content-free; do not log queries, facts or secrets. Synthetic native/PTC
inner-call event coverage does not claim a full live Agent/PTC runtime deployment test.

[![test](https://github.com/jiangdaxia-AI/hindsight-dsh/actions/workflows/test.yml/badge.svg)](https://github.com/jiangdaxia-AI/hindsight-dsh/actions/workflows/test.yml)

**Long-term project memory for DeepSeek Harness (`dsh`)** — a self-contained Cordis plugin with its
own settings page.

[English](README.md) · [简体中文](README.zh-CN.md)

A repository has a memory: what it did, what it decided, what it learned the hard way. `hindsight-dsh`
gives that memory to the coding agent — as recall on the first prompt of a session, as a knowledge
preamble, and as a set of `hindsight_*` tools. The memory engine is
[Hindsight](https://github.com/vectorize-io/hindsight); this package is the dsh face of it, and owns
the coding-agent runtime it runs on.

## Upstream provenance

This fork retains its original MIT attribution (Vectorize AI, Inc., and jiangdaxia) in `LICENSE`.
The original vendored runtime lineage is recorded separately in `vendor/VENDOR.json`; parity changes
in this build were selectively reviewed from `hindsight-integrations/coding-agents` version0.9.1,
commit `534f2c46fb791810ac6b13579bdd0c13acab57ff`. The inventory pins this fork's actual source,
not a claim that the fork equals upstream. Other-host installers/adapters and known unsafe upstream
fallback behavior are intentionally not copied. Fork UI, model selection, background recall,
compaction and code-fact capabilities remain first-party extensions.

## Bank identity migration safety

The implicit dynamic default is now `coding-agent::<name>-<root-hash>`: the hash is derived from
its canonical project root, so unrelated repositories with the same basename do not silently share
memory. Linked worktrees resolve to the main root by default; `resolveWorktrees: false` keeps
checkout-local identity. Explicit `bankId`, `mapPathToBank` and `bankIdTemplate` routing is unchanged.

**An existing basename-only bank is not automatically adopted, copied, renamed, deleted or reset.**
After upgrading, an implicit bank may therefore look empty. Inspect the old bank deliberately before
choosing whether to keep it. To continue using it, set its exact old `bankId` explicitly (and leave
`dynamicBankId` unset or false), or set an explicit mapping/template. Do not select an old shared bank
unless sharing with every repository routed there is intentional. No migration operation runs on
startup, and this package does not claim that existing memory has been transferred.

## Why this exists

An agent starts every session knowing nothing about the repository it is about to change. The usual
answers are a hand-written `AGENTS.md` (stale by Thursday) and a long `git log` (unreadable at
scale). Memory should be a service: written on every turn, extracted into facts and knowledge pages
by a model, and retrieved on demand — without the user ever configuring a memory file.

- **One install, no config files.** The plugin carries a settings page (**Settings → Hindsight**), so
  the endpoint, the mode and the memory behaviour are set inside dsh rather than in
  `~/.hindsight/coding-agent.json`.
- **Self-contained.** `dist/host.js` inlines the whole memory runtime, including Schemastery and the
  Hindsight client; the package has **zero runtime dependencies**, so nothing has to resolve inside a
  profile.
- **Never blocks the host.** Every lifecycle listener fails open, and so does plugin binding: a
  failure disables memory and writes one line to the plugin log instead of failing the application's
  boot. Recall is bounded by `reflectPatienceMs`, so a slow synthesis is delivered on a later step
  rather than waited for on the critical path.
- **Local by default.** A fresh profile starts in `daemon` mode, which runs a Hindsight server on the
  machine, so no account is needed.
- **Visible.** `/hindsight` and `hindsight-dsh` report which bank a repository resolves to, what is
  in it, and whether it is healthy — read-only, without spending a model turn.

## Screenshots

### Settings page

| | |
|---|---|
| ![Settings → Hindsight: one memory bank per project](docs/images/settings-per-project-memory.png) | ![The local server follows dsh's own model](docs/images/settings-reuse-dsh-model.png) |
| One memory bank per project — facts, sessions and last write, with the one destructive action. | The local server can follow the model dsh is already using, so there is no second key to configure. |

![Connection: local daemon, a server you run, or Hindsight Cloud](docs/images/settings-cloud.png)

### In a session

![Historical context retrieved asynchronously at session start](docs/images/session-async-retrieval.png)

A session opens: historical context is retrieved asynchronously, and the knowledge pages that match
the goal arrive before the first prompt.

| | |
|---|---|
| ![The memory block injected into the turn](docs/images/auto-use-during-turn.png) | ![The hindsight tools loaded on demand](docs/images/tools-on-demand.png) |
| The memory block is injected into the turn, with the relevance rule stated up front. | The `hindsight_*` tools are loaded on demand while the agent works. |

![Facts written and updated as work happens](docs/images/facts-updated-over-time.png)

Facts are written and updated as the work happens — the tool result comes back with the document id.

### Results and handover

![Answers cite past decisions with their dates](docs/images/past-decisions-in-results.png)

Answers cite the past decisions and root causes behind them, with the date they were recorded.

![A handover document built from memory](docs/images/project-handover.png)

A handover document built from memory: six fact searches merged into one report, 479 → 529 lines.

## Requirements

| | |
|---|---|
| `dsh` | 0.2.0-rc.2 or newer (`engines.dsh`) |
| Node | 20+ |
| `uv` / `uvx` | only for the default `daemon` mode — it runs `hindsight-embed`. Install with `curl -LsSf https://astral.sh/uv/install.sh \| sh`, or point the plugin at a server you run. |
| Homebrew's `openssl@3` | only for `daemon` mode on macOS: the embedded PostgreSQL links `/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib`. `brew install openssl@3` ([brew.sh](https://brew.sh)). |

## Install

**From npm** — the published package, one command:

```sh
dsh plugin --profile web add hindsight-dsh
```

**From GitHub** (source install, if you would rather pin a commit; the `prepare` script builds both
halves on install):

```sh
dsh plugin --profile web add github:jiangdaxia-AI/hindsight-dsh
```

The package declares `dsh.bundle.patch`, so the profile picks the Loader row up automatically;
nothing else needs editing. Restart, or let a running dsh apply the change through its config watcher.

**From a checkout** (development):

```sh
pnpm install && pnpm run build
dsh plugin --profile <profile> add "$PWD"
```

**Manual** (any profile, no package manager) — add the row to that profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: hindsight
      name: "hindsight-dsh"
```

`name` must be the **bare package name**. A row written `hindsight-dsh/dsh` loads the host half and
then silently never serves the browser half, so no settings page appears.

## Quick start

Open **Settings → Hindsight**. The first card sets up local memory with one button:

1. **Runtime** — `uv` is located the way the shell would have, and installed with the vendor's own
   installer when it is missing entirely.
2. **Model** — resolved from the page's own fields, then the environment, then **the provider dsh is
   already using**, and finally the Claude Code CLI (which needs no key). The key goes into the local
   server's process environment — never to the browser, the settings document, the status or a log.
3. **Service** — the detached starter is launched, and `/health` is polled until it answers.

The card then reports what happened: ready, with the service URL and the model it chose; or failed,
with the reason and a retry. A profile pointed at `self-hosted` or `cloud` offers **Check** for the
configured server — it is never silently moved to the local service.

The section has four views over one unsaved draft: **Overview** (the status projection, the project
libraries, and a short snapshot of the configuration in force), **Memory** (delivery, the three
recall channels and their caps, write-back), **Connection** (mode, endpoint, bank, the local model)
and **Diagnostics** (manual reachability plus the technical values). Switching a view keeps the
draft; Save is the same form footer in every view. When the host resolves all three recall channels
to `off`, Overview and Memory say so explicitly: automatic memory will not add anything to the
prompt, even though the first-prompt setting still reads "Recalled memories".

> **Use a flash model.** Fact extraction and consolidation are frequent, short-context calls, so a
> cheap, fast **flash-series** model is the right choice — `qwen3.8-flash`, `hy4-flash`, and the
> like. Name one in the local server's model field, or leave it blank to follow the model dsh is
> already using. A flagship model costs more per turn and buys little on extraction.

## Configure

Everything is saved through the profile's own config patch, so it survives restarts and applies to
every session of that profile.

| Field | Default | Meaning |
|---|---|---|
| Memory enabled | on | Off leaves sessions unmemoried and registers no tools. |
| Where memory lives | Local daemon | `daemon` starts a local server on demand; `self-hosted` talks to a server you run; `cloud` talks to Hindsight Cloud. |
| API URL | — | Ignored in daemon mode. Blank uses the mode's default. |
| API token | — | Bearer token when the server wants one. Stored in the profile config, never sent back to a browser; blank keeps the stored one. |
| Daemon port | 9077 | The local daemon's port. A healthy server already there is adopted. |
| uv directory | — | Where `uv`/`uvx` live, when dsh cannot find them. Blank searches the usual install locations. |
| Local service model | Follow dsh | Which of dsh's already-configured models the **local** service extracts facts with. It reuses that model's endpoint and key; there is no separate provider/base-URL/key to maintain. |
| First prompt receives | A reflect synthesis | `reflect`, `pages`, `recall` or `nothing`. |
| Retrieval on every turn (`autoInjectEveryTurn`) | off | Repeats `pages` or raw `recall` for each user turn; `reflect` and `none` ignore it. The saved value survives changing modes. |
| Automatic retrieval timeout (`injectTimeoutMs`) | 7000 ms | Deadline for automatic retrieval, including a background request. Reflect synthesis has its own budgets below. |
| Recall in the background | off | With `recall`, the legacy shortcut for the prompt channel. Explicit channel depths below are independent of it and supersede it. A ready result can only be appended to a later natural step of the same turn. |
| Synchronous recall depth / cap | low / 2000 | Channel A: the retrieval awaited before a step's first model call. `off` leaves the step to the background channels. |
| Background prompt depth / cap | off / 2000 | Channel B: the same user prompt asked without holding the step, delivered later in the turn. Runs alongside A. |
| Background assistant depth / cap | off / 2000 | Channel C: committed intermediate tool-call text of the same turn. Shares one flight per session with B; both are skipped, never queued, when the host's four transports are busy. |
| Write sessions back | on | Store each completed exchange. |
| Survive context compaction | on | Keep what compaction removes recoverable. |
| Retain code changes | off | One code-grounded fact per turn that changed files. |
| Seed cold repositories | on | Seed a repository's bank from git history on its first session. |
| Only opted-in repositories | off | With it on, an unlisted directory leaves no trace. |
| Recall tool depth / cap | mid / none | The explicit `hindsight_recall_facts` policy. Independent of the automatic one; a per-call argument still wins. |
| Shared bank id | — | One bank for every repository. Blank = one bank per repository. |
| Per-repository bank name | `coding-agent::{gitProject}` | Placeholders: `{gitProject} {project} {harness} {channel} {user}`. |
| Log level | info | Verbosity, in `~/.hindsight/coding-agents-logs`. |

**Precedence.** The settings page is the highest layer, above `HINDSIGHT_*` environment variables and
above `~/.hindsight/coding-agent.json` — but only from its **first save**. Until you save the page
once, it projects *nothing*: a hand-configured shared file stays in force untouched. After the first
save, a text field left blank is *omitted* rather than written as empty, so the file still supplies
endpoints, tokens and bank ids the page does not name.

## Autorecall: contextual automation only

The separate **Autorecall** tab controls automatic fact retrieval. The previous A/B/C channels,
legacy modes and their settings/environment variables are removed, with **no migration**.
Manual recall/reflect, knowledge pages, retention, compaction and bank management are unchanged.
`autoInject` now selects only `pages`, `reflect`, or `none`; it is independent of Autorecall.
Reflect fallback searches knowledge pages only, never raw facts.

| Setting | Default | Meaning |
|---|---|---|
| `contextualEnabled` | false | Master: off prevents new intake, searches and delivery. Stored state is not erased. |
| `contextualUserText`, `contextualAssistantText`, `contextualToolTitle` | true | Independent admission to one session buffer; admission itself is not a search trigger. |
| `contextualWindow` | 12 | Last permitted entries (1–1000), shared across turns and sources. |
| `contextualQueryChars` | 2000 | Query code points including labels (18–100000). |
| `contextualRenewalPercent` | 100 | Renewal threshold X (1–100%). |
| `contextualNewEntries` | 3 | New bounded participants threshold K (1–1000). |

Each independent trigger has the accessible slider levels `off`, `low`, `mid`, `high`, all default
`off`: `contextualTriggerNewUser`, `contextualTriggerNewAssistant`, `contextualTriggerToolTitle`,
`contextualTriggerFirstNonempty`, `contextualTriggerWindowRenewal`, `contextualTriggerNewEntries`,
`contextualTriggerStepEnd`, `contextualTriggerTurnEnd`. Colliding reasons make one search at the
maximum enabled level. Sources never select a trigger budget; editing settings never searches.
All sources off warns and cannot create an empty query.

Thresholds use the final bounded query participants **I**, not the whole buffer. **P** is the previous
successful I and **S** the union of successful I in the active backend/bank namespace. Every request
requires nonempty I and fresh participants I−S. First-nonempty requires no previous successful
search; renewal is `100 × |P−I| / |P| >= X`; new entries requires `|I−S| >= K`. Empty successful
results still mark participants; errors mark none. Replayed history does not itself trigger.
Only one physical request runs per session: natural events during it coalesce and are re-evaluated
after settlement. Results are delivered on natural host steps, without an extra inference.

**The two reflection budgets** are deliberately not on the page — they are measurements about your
model route, not preferences. Both live in `~/.hindsight/coding-agent.json` (or as
`HINDSIGHT_REFLECT_PATIENCE_MS` / `HINDSIGHT_REFLECT_TIMEOUT_MS`):

| Key | Default | Meaning |
|---|---|---|
| `reflectPatienceMs` | 5000 | How long one step waits for that session's synthesis of the bank's history. After that the step is answered from a knowledge-page search and the synthesis is left running. `0` never waits. |
| `reflectTimeoutMs` | 20000 | How long the synthesis may take to *succeed*. A slow model route needs this in the minutes. |

**The recall tool's deadline** is the same kind of measurement, and it used to be a constant:
`hindsight_recall_facts` waited 20 s, while `budget: "mid"` recall on a populated bank measures
21–25 s — so the shared search aborted on every call there and no setting could raise it. It is now
120 s by default and configurable in the same file (`HINDSIGHT_RECALL_TIMEOUT_MS`):

| Key | Default | Meaning |
|---|---|---|
| `recallTimeoutMs` | 120000 | How long `hindsight_recall_facts` waits for the server. Keep it below `reflectToolTimeoutMs`: a recall that needs a synthesis-sized budget is a symptom, not a setting. |

**Choosing which facts a recall returns.** There are two independent surfaces, and they do not share
a request body:

- **Automatic recall** (`autoInject: "recall"`, and the reflect fallback) sends the configured
  `recallOptions` — `types` (`["observation"]` by default, a mixed list, or `null` for every class),
  `budget` (`low`) and `max_tokens` (`2000`), merged over the runtime defaults. It is meant to fit a
  hook window, so its default is the narrow, cheap one; a bank with consolidation off never grows
  observations, and those set `{"types": ["world", "experience"]}` or `{"types": null}`.
- **Explicit recall** (`hindsight_recall_facts`, called by the model on purpose) takes a `kind`
  preset — `code`, `preference`, `experience`, `all` — or the canonical classes directly:
  `types: ["world", "experience"]` (1–3 of `observation`, `world`, `experience`). `types` and `kind`
  are alternatives: sending both is refused before any request, because each one would silently
  narrow or discard the other. `code` remains the only selector that filters by provenance tag, so
  it keeps returning nothing until code-fact ingestion is enabled; `types` never adds a tag filter,
  never changes the bank, and never changes the result shape.

A call may also name its own depth and cap: `budget` (`low|mid|high`) and `max_tokens` (an integer
1–1,000,000). Precedence is per-call argument → the configured explicit policy → the invariant wire
default (`mid`, and NO `max_tokens` key at all, so the server's own default applies). These are
separate settings from the automatic ones on purpose — the automatic body must fit a hook window,
while a caller is waiting on this one:

| Key | Default | Meaning |
|---|---|---|
| `recallToolBudget` (`HINDSIGHT_RECALL_TOOL_BUDGET`) | `mid` | Depth of an explicit recall. |
| `recallToolMaxTokens` (`HINDSIGHT_RECALL_TOOL_MAX_TOKENS`) | unset | Cap on the returned fact text, 1–1,000,000. Unset sends no `max_tokens`. |

The settings page writes these through the same config layers as every other scalar, and **owns them
only from the moment it claims them**: the first save stores the values then in force together with
the file's other `recallOptions` keys, so upgrading to a build with these fields cannot change what a
session recalls. An unreadable stored value is ignored with a warning — it never reaches the wire.

**Which banks the reports may touch** (`manageBanks`, or `HINDSIGHT_MANAGE_BANKS` as a
comma-separated list) defaults to empty, meaning exactly the bank this profile resolves to. Name
extra ids there only if several projects deliberately share banks; the deletion guard still accepts
only the current bank, and nothing outside the list is listable, readable or deletable from the
command, the CLI or the settings page.

## How it works

```
dsh host                                    browser
┌───────────────────────────────┐          ┌──────────────────────────────┐
│ hindsight-dsh  (dist/host.js) │          │ hindsight-dsh (lib/client.js) │
│  Config  ← Schemastery schema │          │  Settings → Hindsight         │
│  apply(ctx, config)           │          │  ctx.configForms.get(…)       │
│      │ overrides layer        │          │  ctx.slots → settings.section │
│      ▼                        │          └──────────────┬───────────────┘
│  memory runtime (inlined)     │◄──── settings document ─┘
│  recall · retain · tools      │      (profile cordis.patch.yml)
└───────────────────────────────┘
```

A session flows through memory event by event — every handler is fail-open, so a daemon that is down
costs that one effect, never the turn:

```
session opens ── agent/created ─▶ bank resolved · compaction ledger restored · seed if cold
you send a prompt ── agent/pre-step ─▶ recall within reflectPatienceMs → block injected (deduped)
a slow synthesis lands ── agent/pre-step (any later step) ─▶ injected then, once
model works (may call hindsight_* tools) ── session/event ─▶ ledger folded (O(1) per append)
turn completes ── agent/turn-stopping ─▶ transcript retained · code facts (opt-in)
dsh compacts ── session/event ─▶ dropped spans retained as compaction:<session>:<id>
session closes ── agent/disposed ─▶ in-flight writes drained · per-session state dropped
```

The runtime itself is `vendor/coding-agents/`, forked out of
[`hindsight-integrations/coding-agents`](https://github.com/vectorize-io/hindsight/tree/main/hindsight-integrations/coding-agents)
and now **this package's own source**: a change to it is an ordinary change here, and
`scripts/pin-runtime.mjs` guards that source and re-pins it (`--record`) rather than pulling it from
anywhere.

## Inspecting memory

Memory is otherwise invisible from the outside: the plugin writes to a bank on a server, and the
agent's own `hindsight_*` tools are the only window onto it — the model has to ask. Two front doors
open the same read-only reports to *you*:

- **`/hindsight`** inside dsh (Web client and CLI). It runs against the agent without creating a
  model message, so asking costs no turn and never enters the context the model reasons over.
- **`hindsight-dsh`** from a shell — the same code, for when the thing being debugged is dsh itself.
  `dist/cli.js` is the package's `bin` entry, so `npx hindsight-dsh doctor` also works.

```text
/hindsight                        this repository: resolved bank, records, sync state, log paths
/hindsight banks                  the bank(s) this profile manages, newest write first
/hindsight bank <bank_id>         one managed bank: documents, knowledge pages, running extractions
/hindsight documents <bank_id>    that bank's documents: id, last write, provenance tags
/hindsight status                 readiness: the policy in force, this bank's records, honestly partial
/hindsight doctor                 plugin self-check: bind line, daemon, config, logs
```

```console
$ /hindsight
hindsight · dsh memory
  plugin    daemon · http://127.0.0.1:9077 · daemon healthy
  repo      /Users/me/work/api → coding-agent::api
  records   686 facts · 7 documents · 5 knowledge pages · last write 2026-10-14 15:01
  sync      synced · gitlog yes · deepen 12/36 · chats 4 · pages 5 · survey 2 behind · ops 0
  projects  1 bank(s) managed here, 2 total — /hindsight banks
  config    ~/.hindsight/coding-agent.json
  logs      ~/.hindsight/coding-agents-logs
```

```console
$ hindsight-dsh status
hindsight status · /Users/me/work/api
  repo      coding-agent::api
  memory    available
  policy    recall · first prompt · types observation · budget low · cap 2000 tokens
  channels  sync low, cap 2000 · background prompt off · background assistant off
  facts     observations 42 · world 6 · experience —
  records   documents 7 · pending 0 · last write 2026-10-14 15:01
```

`status` is the one report that answers "is memory working HERE" rather than "what is in the bank":
it prints the resolved automatic policy (source, cadence, fact types, depth and token cap), then each
recall channel's own depth and cap (`all off` when no channel runs), then one bounded `GET` of the
current bank's counters. It never lists other banks, never accepts a bank
selector, and prints a counter the server did not report as `—` — a zero it did report stays `0`. An
opted-out directory, a disabled bank and a bank that has never been written to are three different
lines, not one empty scoreboard. `hindsight-dsh status --json` emits the same report as data.

The same listing is on the settings page — **Settings → Hindsight → Project libraries** — where it
also carries the one destructive action the reports deliberately do not: deleting a bank. **Both
front doors are scoped to the bank this profile is configured for**, plus any ids you name in
`manageBanks`; there is no flag, query parameter or "show all" control that widens that, because a
bank is another project's memory, not this plugin's inventory. A count the server cannot answer is
shown as `—`, never as `0`.

Deleting is narrower still: only the profile's CURRENT bank can be removed, the POST body must
repeat the id in `confirmBankId`, and the host re-reads the server's listing before it sends the
delete. A bank you only *read* through `manageBanks` cannot be deleted from here, and its row
carries no delete control at all.

The card describes the **dsh process's working directory**, not the session you happen to be in: a
host launched from a GUI starts wherever the application put it. With `optInOnly` set, or a
`disabled` section for that path/bank, the card is empty and deletes nothing — resolve the directory
you mean, or name the banks you want to see in `manageBanks` (still read-only), and relaunch dsh from
the project.

A machine can have no `node` on `PATH` while dsh ships its own, which is exactly the machine this
plugin is usually debugging on. `scripts/hindsight-dsh` covers that: it runs the same CLI through the
application's binary in Node mode, and prefers a real `node` when one exists.

## Repository layout

| Path | What it is |
|---|---|
| `src/` | The plugin: host half (`host.ts`, `settings.ts`), browser half (`client/`), CLI (`cli.ts`), setup (`uv.ts`, `daemon-llm.ts`). |
| `vendor/coding-agents/` | The coding-agent memory runtime, carried in-tree and inlined at build time. |
| `scripts/` | Build, runtime pinning, and the packaging contract checks. |

## Development

```sh
pnpm install
pnpm run build           # dist/host.js (host) + dist/cli.js (shell reports) + lib/client.js (browser)
pnpm test                # unit tests; no dsh needed
pnpm run typecheck
pnpm run check-runtime   # the runtime still matches vendor/VENDOR.json, and its imports are closed
pnpm run record-runtime  # after a deliberate change to vendor/coding-agents: re-pin it
pnpm run check-contract  # after a build: the manifest, the artifacts and `files` agree
```

A build that needs a package `package.json` does not declare fails here, not at a user's first
prompt. The vendored runtime is *bundled*, not resolved: an install is a link and a copy, with
nothing for a profile's module system to look up.

**Publishing** happens in CI, from a tag — there is no npm token anywhere:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

`.github/workflows/publish.yml` re-runs every guard, builds, and publishes with `--provenance`.
npm trusts the workflow through **OpenID Connect**: the runner mints a short-lived identity token,
npm checks it against the trusted publisher configured on the package, and the credential dies with
the job. A rename of the repository or of the workflow file has to be re-configured on npm, since
that pairing is the trust.

`files` ships `dist`, `lib`, `skill`, `cordis.patch.yml` and this README — not `vendor/` or `src/`, which are
build-time only.

## Additional runtime configuration and compatible tools

Canonical tools are `hindsight_search_pages`, `hindsight_list_pages`, `hindsight_read_page`.
The old `hindsight_search_knowledge_pages`, `hindsight_list_knowledge_pages`,
`hindsight_read_knowledge_page` remain aliases of the same handlers/bank policy. Search returns
server-ranked candidates, not a relevance guarantee: snippets may be opening text. No arbitrary
RRF score cutoff is imposed. Capture accepts `page_id` or legacy `relates_to_page_id` (conflicting
values are rejected), returns the server page id and created/updated action, and reports partial
completion explicitly. Ingest hashes the exact original title, including ASCII punctuation/case;
an explicit `document_id` deliberately targets a known old document instead.

These advanced shared-config fields do not silently become page-owned on an unrelated Save:

| Field | Default / behavior |
|---|---|
| `apiHeaders` | `{}`; fixed secret headers, `HINDSIGHT_API_HEADERS` JSON object; bearer token wins over case-insensitive configured Authorization |
| `writeTools` | `true`; false hides capture/ingest and their guide instructions, not automatic retention |
| `sessionContext` | `[]`; ordered `page:<id>`, `mental_model:<id>`, bare model id; parallel stored reads, once/session, bounded5s |
| `injectQueryMaxChars` | unset; positive search/recall query cap, not reflect prompt truncation |
| `autoInjectEveryTurns` | `0`; retrieval source cadence/current prompt, reflect remains once/session; old `autoInjectEveryTurn` still honored |
| `toolGuideMoments` | unset; replace search trigger examples only, never crediting requirements |
| `pageScope` | unset; explicit source-query scoping sentence; empty string intentionally removes default scope |
| `keepToolInputs` | `{}`; tool name → input field or `{field,match}` regex, optional named `text` capture; bounded and injection-stripped |
| `recallTags` / `recallTagsMatch` | `[]` / `all`; recall+reflect filters, NOT page authorization/isolation; code-fact provenance stays `all_strict` |

Scalar environment fallbacks use `HINDSIGHT_` plus SCREAMING_SNAKE field names; list values are
comma-separated. Structured maps such as `keepToolInputs` stay file-only. Explicit file/harness/
path/bank and page-owned values retain their documented precedence. Live retain stamps support
`{branch}` and authoritative `metadata.branch`; history imports do not stamp today's branch onto
old chats. `per_source` observation scopes keep the global scope plus individual source scopes.

Two hand-maintained companion skills ship under `skill/hindsight-coding-agent` and
`skill/hindsight-coding-agent-setup`, with canonical/legacy names and DSH-only compaction/recall
features. They are package assets, not an instruction to install or modify a user's skills during
verification.

## Maintainers

| Area | Maintainer |
|---|---|
| Releases, the configuration contract, the vendored runtime | **jiangdaxia** ([@jiangdaxia-AI](https://github.com/jiangdaxia-AI)) |
| Recall behavior — how memory is retrieved and delivered | **torch817** ([@torch817](https://github.com/torch817)) |
| The settings interface — the page, its controls, and their tests | **torch817** ([@torch817](https://github.com/torch817)) |

Recall and settings questions go to @torch817; release and contract questions to @jiangdaxia. Bug
reports and feature requests are welcome as issues either way. `DESIGN.md` is the contract the
settings section is held to.

## Troubleshooting

| Symptom | Cause |
|---|---|
| No **Settings → Hindsight** page | The browser half was not served. Check the Loader row names the bare package, and that `lib/client.js` is in the installed package. |
| `hindsight: memory disabled — the plugin failed to bind` | The host half threw while binding; a bug in the plugin, reported instead of failing the app's boot. |
| Daemon mode never answers | `uv`/`uvx` is not on `PATH`, or its embedded PostgreSQL cannot load Homebrew's OpenSSL on macOS (`brew install openssl@3`), or no model is configured for the local server. The daemon's own log is `~/.hindsight/profiles/<profile>.log`. |
| A session has no memory but the log looks clean | `hindsight-dsh doctor`: a bind line is written only when the bind **completed**, so its absence (or a `FAILED` line) is the failure itself. |
| The first prompt hangs for a minute, then answers | The awaited `agent/pre-step` is waiting on a reflect synthesis whose model route is slow. A step waits at most `reflectPatienceMs`; raise it only if you accept the latency. |

The plugin's log is `~/.hindsight/coding-agents-logs/plugin.log` (override with
`HINDSIGHT_LOG_FILE`), and it starts with one line per process naming the mode in force.
`node dist/cli.js doctor` prints the same picture without needing dsh to be running.

## License

MIT — see [LICENSE](LICENSE). The memory engine and the vendored coding-agent runtime come from
[Hindsight](https://github.com/vectorize-io/hindsight) (© Vectorize AI, Inc., MIT); the dsh plugin is
© jiangdaxia.

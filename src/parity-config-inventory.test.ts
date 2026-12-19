import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveConfig, readEnvConfig, applyBankConfig } from "../vendor/coding-agents/src/core/config";
import { AUTORECALL_KEYS } from "../vendor/coding-agents/src/core/autorecall-fields";
import { ATTENTION_KEYS } from "../vendor/coding-agents/src/core/session-attention-config";
import { toRuntimeConfig } from "./settings";
const preserved = [
  {
    "field": "serverMode",
    "env": "HINDSIGHT_SERVER_MODE",
    "na": false
  },
  {
    "field": "apiUrl",
    "env": "HINDSIGHT_API_URL",
    "na": false
  },
  {
    "field": "apiToken",
    "env": "HINDSIGHT_API_TOKEN",
    "na": false
  },
  {
    "field": "mcpServerName",
    "env": null,
    "na": true
  },
  {
    "field": "apiHeaders",
    "env": "HINDSIGHT_API_HEADERS",
    "na": false
  },
  {
    "field": "apiPort",
    "env": "HINDSIGHT_API_PORT",
    "na": false
  },
  {
    "field": "daemonIdleTimeout",
    "env": "HINDSIGHT_DAEMON_IDLE_TIMEOUT",
    "na": false
  },
  {
    "field": "daemonProfile",
    "env": "HINDSIGHT_DAEMON_PROFILE",
    "na": false
  },
  {
    "field": "embedVersion",
    "env": "HINDSIGHT_EMBED_VERSION",
    "na": false
  },
  {
    "field": "embedPackagePath",
    "env": "HINDSIGHT_EMBED_PACKAGE_PATH",
    "na": false
  },
  {
    "field": "bankId",
    "env": "HINDSIGHT_BANK_ID",
    "na": false
  },
  {
    "field": "dynamicBankId",
    "env": "HINDSIGHT_DYNAMIC_BANK_ID",
    "na": false
  },
  {
    "field": "bankIdTemplate",
    "env": "HINDSIGHT_BANK_ID_TEMPLATE",
    "na": false
  },
  {
    "field": "mapPathToBank",
    "env": null,
    "na": false
  },
  {
    "field": "resolveWorktrees",
    "env": "HINDSIGHT_RESOLVE_WORKTREES",
    "na": false
  },
  {
    "field": "optInOnly",
    "env": "HINDSIGHT_OPT_IN_ONLY",
    "na": false
  },
  {
    "field": "optInPaths",
    "env": "HINDSIGHT_OPT_IN_PATHS",
    "na": false
  },
  {
    "field": "harness",
    "env": "HINDSIGHT_HARNESS",
    "na": false
  },
  {
    "field": "disabled",
    "env": "HINDSIGHT_DISABLED",
    "na": false
  },
  {
    "field": "retainSessions",
    "env": "HINDSIGHT_RETAIN_SESSIONS",
    "na": false
  },
  {
    "field": "skipOriginators",
    "env": null,
    "na": true
  },
  {
    "field": "maxParallelRetains",
    "env": "HINDSIGHT_MAX_PARALLEL_RETAINS",
    "na": false
  },
  {
    "field": "reflectToolTimeoutMs",
    "env": "HINDSIGHT_REFLECT_TOOL_TIMEOUT_MS",
    "na": false
  },
  {
    "field": "reflectBudget",
    "env": "HINDSIGHT_REFLECT_BUDGET",
    "na": false
  },
  {
    "field": "writeTools",
    "env": "HINDSIGHT_WRITE_TOOLS",
    "na": false
  },
  {
    "field": "pageSearchLimit",
    "env": "HINDSIGHT_PAGE_SEARCH_LIMIT",
    "na": false
  },
  {
    "field": "keepToolInputs",
    "env": null,
    "na": false
  },
  {
    "field": "toolGuideExtra",
    "env": "HINDSIGHT_TOOL_GUIDE_EXTRA",
    "na": false
  },
  {
    "field": "sessionContext",
    "env": "HINDSIGHT_SESSION_CONTEXT",
    "na": false
  },
  {
    "field": "toolGuideMoments",
    "env": "HINDSIGHT_TOOL_GUIDE_MOMENTS",
    "na": false
  },
  {
    "field": "pageScope",
    "env": "HINDSIGHT_PAGE_SCOPE",
    "na": false
  },
  {
    "field": "pageRefreshEveryTurns",
    "env": "HINDSIGHT_PAGE_REFRESH_EVERY_TURNS",
    "na": false
  },
  {
    "field": "pageTriggerType",
    "env": "HINDSIGHT_PAGE_TRIGGER_TYPE",
    "na": false
  },
  {
    "field": "pageTriggerCron",
    "env": "HINDSIGHT_PAGE_TRIGGER_CRON",
    "na": false
  },
  {
    "field": "pages",
    "env": null,
    "na": false
  },
  {
    "field": "customPages",
    "env": null,
    "na": false
  },
  {
    "field": "autoSeed",
    "env": "HINDSIGHT_AUTO_SEED",
    "na": false
  },
  {
    "field": "seedLimit",
    "env": "HINDSIGHT_SEED_LIMIT",
    "na": false
  },
  {
    "field": "codebaseSurvey",
    "env": "HINDSIGHT_CODEBASE_SURVEY",
    "na": false
  },
  {
    "field": "surveyModel",
    "env": "HINDSIGHT_SURVEY_MODEL",
    "na": false
  },
  {
    "field": "surveyBudgetUsd",
    "env": "HINDSIGHT_SURVEY_BUDGET_USD",
    "na": false
  },
  {
    "field": "logLevel",
    "env": "HINDSIGHT_LOG_LEVEL",
    "na": false
  },
  {
    "field": "autoUpdate",
    "env": "HINDSIGHT_AUTO_UPDATE",
    "na": false
  },
  {
    "field": "surveyRefreshCommits",
    "env": "HINDSIGHT_SURVEY_REFRESH_COMMITS",
    "na": false
  },
  {
    "field": "gitIngest",
    "env": "HINDSIGHT_GIT_INGEST",
    "na": false
  },
  {
    "field": "retainTags",
    "env": "HINDSIGHT_RETAIN_TAGS",
    "na": false
  },
  {
    "field": "retainMetadata",
    "env": null,
    "na": false
  },
  {
    "field": "retainContext",
    "env": null,
    "na": false
  },
  {
    "field": "recallTags",
    "env": "HINDSIGHT_RECALL_TAGS",
    "na": false
  },
  {
    "field": "recallTagsMatch",
    "env": "HINDSIGHT_RECALL_TAGS_MATCH",
    "na": false
  },
  {
    "field": "manageBankConfig",
    "env": "HINDSIGHT_MANAGE_BANK_CONFIG",
    "na": false
  },
  {
    "field": "retainExtractionMode",
    "env": "HINDSIGHT_RETAIN_EXTRACTION_MODE",
    "na": false
  },
  {
    "field": "defaultBankConfig",
    "env": null,
    "na": false
  },
  {
    "field": "observationScopes",
    "env": "HINDSIGHT_OBSERVATION_SCOPES",
    "na": false
  },
  {
    "field": "harnesses",
    "env": null,
    "na": false
  },
  {
    "field": "banks",
    "env": null,
    "na": false
  },
  {
    "field": "paths",
    "env": null,
    "na": false
  }
];
const removed = ["autoInject", "autoInjectEveryTurn", "autoInjectEveryTurns", "injectTimeoutMs", "injectQueryMaxChars", "autoReflect", "reflectTimeoutMs", "recallOptions", "recallOmit", "contextualWindow", "contextualAttentionEnabled", "contextualMinRerankerScoreEnabled", "contextualMinRerankerScore"];
const inventory = [...preserved, ...[...AUTORECALL_KEYS, ...ATTENTION_KEYS,
  "recallTimeoutMs", "recallToolBudget", "recallToolMaxTokens", "manageBanks", "compactionAware", "compactionRetain",
  "compactionMaxChars", "rehydrateMode", "rehydrateMaxChars", "rehydrateSessionMaxChars", "rehydrateMaxHandles",
  "codeFactEnabled", "codeFactMaxChars", "toolDefaults"].map(field => ({ field, env: null, na: false }))];
describe("configuration inventory after legacy automatic pipeline removal", () => {
  it("has unique fields and two justified foreign-host dispositions", () => {
    expect(new Set(inventory.map(r => r.field)).size).toBe(inventory.length);
    expect(inventory.filter(r => r.na).map(r => r.field)).toEqual(["mcpServerName", "skipOriginators"]);
  });
  it.each(inventory)("$field is resolved/preserved or explicitly foreign-host N/A", ({ field, env, na }) => {
    const source = readFileSync(new URL("../vendor/coding-agents/src/core/config.ts", import.meta.url), "utf8");
    if (na) return;
    const base = resolveConfig({});
    if (field === "harnesses") expect(source).toContain("layer.harnesses");
    else expect(Object.prototype.hasOwnProperty.call(base, field)).toBe(true);
    expect(toRuntimeConfig({})).not.toHaveProperty(field);
    if (env) expect(readEnvConfig({ [env]: "" })).not.toHaveProperty(field);
    expect((applyBankConfig(base, "b", "/synthetic").cfg as unknown as Record<string, unknown>)[field])
      .toEqual((base as unknown as Record<string, unknown>)[field]);
  });
  it.each(removed)("does not resolve or project the retired %s setting", field => {
    const cfg = resolveConfig({ [field]: true } as never);
    expect(cfg).not.toHaveProperty(field);
    expect(toRuntimeConfig({ adopted: true, ownedFields: JSON.stringify([field]), [field]: true } as never)).not.toHaveProperty(field);
  });
});

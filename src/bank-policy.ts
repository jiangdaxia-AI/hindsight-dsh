/**
 * Which banks this profile may touch, and which one it may destroy.
 *
 * WHY THIS EXISTS. The runtime's model-facing tools never took a bank parameter — they close over
 * the client and the bank the session resolved to. The surfaces BESIDE them did not have that
 * property: `/hindsight banks --all` listed every bank on the server, `/hindsight bank <id>` and
 * `/hindsight documents <id>` read any id, and the settings page's `/api/hindsight/libraries` route
 * could list all banks and DELETE any of them, another tenant's bank included. A bank is somebody
 * else's memory; an inspection convenience is not authority over it.
 *
 * THE RULE, and it is fail-closed twice over:
 *
 *  1. READ — a surface may address the bank this process/resolved directory is configured for, plus
 *     exactly the ids an operator wrote into `manageBanks`. Nothing else. The default is therefore
 *     one bank, and a config that names nothing extra reaches nothing extra.
 *  2. DESTROY — only the CURRENT bank, and only when there is one. `manageBanks` widens reading; it
 *     deliberately does NOT widen deletion, because "I share this bank between two projects" is not
 *     "either project may drop it". A process that resolved no bank can delete nothing.
 *
 * WHAT "NO BANK" MEANS HERE, and why it is not just `bankId === ""`. The runtime keeps the DERIVED
 * id when a context is switched off: `applyBankConfig` returns `disabled: true` with the id intact
 * for `optInOnly` (directory not opted in), `paths.<dir>.disabled` and `banks.<id>.disabled`, and
 * only the global `disabled` switch clears it. Reading the id alone therefore made every per-repo
 * opt-out deletable and readable — the opposite of what those switches promise. A disabled context
 * has no current bank HERE, whatever id it would have used: `current` is `""`, the derived id is
 * not implicitly readable, and only an explicit `manageBanks` grant still reads (never deletes).
 *
 * Both checks run BEFORE any request is built, so a refusal is not a 403 from a server that already
 * saw the id: nothing leaves the process. That is also what the regression tests assert — the
 * transport's call log stays empty for a refused id.
 *
 * This is a guard rail for the plugin's own surfaces, not a security boundary. The Hindsight server
 * ships no auth in the version this targets, and an agent with a shell reaches it directly; the
 * README says so. What it does guarantee is that THIS plugin no longer hands out cross-bank listing,
 * reading or deletion that the configured bank does not justify.
 */
import type { Config } from "../vendor/coding-agents/src/core/config";

/** Every refusal carries this code, so a caller can tell a policy refusal from a server failure. */
export const BANK_ACCESS_DENIED = "bank-not-allowed";

/** The refusal a policy check raises. `code` is stable; `message` is user-facing. */
export class BankAccessError extends Error {
  readonly code = BANK_ACCESS_DENIED;

  constructor(message: string) {
    super(message);
    this.name = "BankAccessError";
  }
}

/** The banks one resolved memory context may read, and the one (if any) it may remove. */
export interface BankPolicy {
  /** The bank this process/directory is configured for; `""` when memory is off here. */
  current: string;
  /** The readable set: `current` plus `manageBanks`, deduplicated, never containing `""`. */
  allowed: readonly string[];
}

/**
 * Build the policy for one resolved memory context.
 *
 * A context whose config is disabled (the global switch, `optInOnly` outside its list, or a
 * `disabled: true` section for the path/bank) has NO current bank even when the resolver kept the
 * derived id — see the module doc. Its explicit `manageBanks` grants remain readable, because those
 * are an operator's named allowance rather than this context's own identity.
 *
 * @param cfg - the resolved config for the context; `manageBanks` and `disabled` are read.
 * @param resolvedBankId - the bank a session in that context writes to (`""` when none).
 */
export function bankPolicyOf(
  cfg: Pick<Config, "manageBanks" | "disabled">,
  resolvedBankId: string,
): BankPolicy {
  const current = cfg.disabled ? "" : resolvedBankId.trim();
  const allowed: string[] = [];
  for (const candidate of [current, ...(cfg.manageBanks ?? [])]) {
    const id = typeof candidate === "string" ? candidate.trim() : "";
    if (id !== "" && !allowed.includes(id)) allowed.push(id);
  }
  return { current, allowed };
}

/** Whether `bankId` is inside the readable set. */
export function isBankAllowed(policy: BankPolicy, bankId: string): boolean {
  return policy.allowed.includes(bankId);
}

/** How a refusal names the set it is protecting, without leaking anything a caller did not ask for. */
function allowedLabel(policy: BankPolicy): string {
  return policy.allowed.length === 0
    ? "this profile manages no bank here"
    : `managed: ${policy.allowed.map((id) => `"${id}"`).join(", ")}`;
}

/**
 * Refuse a read of a bank outside the policy.
 *
 * @throws BankAccessError before the caller sends anything.
 */
export function assertBankReadable(policy: BankPolicy, bankId: string): void {
  if (isBankAllowed(policy, bankId)) return;
  throw new BankAccessError(`bank "${bankId}" is not managed by this profile (${allowedLabel(policy)})`);
}

/**
 * Refuse a delete of anything but the current bank.
 *
 * @throws BankAccessError before the caller lists or deletes.
 */
export function assertBankRemovable(policy: BankPolicy, bankId: string): void {
  if (policy.current === "") {
    throw new BankAccessError("this profile has no bank here, so nothing can be removed");
  }
  if (bankId !== policy.current) {
    throw new BankAccessError(
      `only this profile's own bank can be removed here ("${policy.current}"), not "${bankId}"`,
    );
  }
}

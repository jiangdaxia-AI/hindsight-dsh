# Changelog

## 0.2.0 — 2026-12-02

### Changed

- `hindsight_recall_facts` now waits 120 s by default (was a hard-coded 20 s, below the measured
  21–25 s latency of `budget: "mid"` recall on a populated bank) and is configurable with
  `recallTimeoutMs` / `HINDSIGHT_RECALL_TIMEOUT_MS`. Values that cannot be a deadline fall back to
  the default instead of failing the call.
- **Breaking:** `/hindsight banks --all` is gone (exit 2, no request). Every admin surface —
  `/hindsight banks`, `bank <id>`, `documents <id>`, the CLI and the settings page — is scoped to
  the bank this profile resolves to, plus ids named in the new `manageBanks` /
  `HINDSIGHT_MANAGE_BANKS` setting. `?all=1` on the settings route is ignored.
- Deleting a bank is narrower than reading it: only the profile's current bank can be removed, the
  request must repeat the id in `confirmBankId`, and the row carries `canDelete` so the card renders
  no delete control for a bank reached through `manageBanks`. A switched-off context (`optInOnly`
  outside its list, a `disabled` path/bank section) now has no current bank at all, so it can
  neither read nor delete its would-be bank.

### Fixed

- The library delete route no longer reports connection or server failures as `404 refused`. A
  failure before the delete is `unreachable` (rendered by the card); a DELETE that errored after it
  left the process is resolved by re-reading the server, so a delete that landed is reported as
  done; a delete whose read-back listing fails still reports success with a `refreshError`.
- The delete POST rejects a declared non-JSON content type, so a cross-origin form post cannot
  reach the destructive route without a preflight.
- `hidden` in the library listing is derived from the server's total instead of the 200-row window,
  so it no longer under-counts a server with more banks than one page.

### Documentation

- The settings card is documented as describing the dsh process's working directory (GUI launches
  use that directory), with `manageBanks` as the read-only remedy.
# Prospective wallet monitoring V1

Builds on validated trading intelligence V1 without changing the quality index or historical evidence. A bounded read-only session loads the compressed index once and anchors at the current canonical slot/cursor after loading. Processes consecutive nonoverlapping slot windows, with a 16-slot lag (not finalized), records immutable hash-linked window files and all token/quote groups. Reports candidate native evidence as a separate conditional context, mixed accumulation/distribution, negative aggregate quote flow, known/unknown address coverage, empty windows, and late rows in previously sealed windows. Does not relabel a positive gross candidate as a proven profitable trader. No provider calls, archive copy, collector restart, strategy authorization, or full-market completeness claim. Default 32 slots, 12 windows, 10-second polls, maximum 60 polls. This is a bounded prototype for 5.13; index refresh and production integration remain pending.

Run: node scripts/category5-prospective-monitor.mjs DIRECTORY INDEX NEW_ROOT 32 12 10 60

AWS tests and real session validation pending.

## Catch-up scheduler

First live 12-window session validated 8,625 observations and 19 convergence observations. Its projection-relative lag grew from 17 to 258 slots because one 32-slot window was processed per 10-second cycle. The revised scheduler drains ready windows without a full idle sleep (25 ms cooperative yield after each successful read, full poll interval only when no window is ready). Each immutable window records projection-relative lag and eligible-window backlog; the session records idle polls, caught-up windows, and maximum and last observed lag. Same fixed slot membership and evidence gates; no network-head or end-to-end execution latency claim. Validate using the existing index and a new bounded live session. AWS validation of the scheduler pending.

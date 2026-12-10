# Mission Museaux individual recovery candidate

This optional worker is a proposed replacement for the batch worker rolled back on 2026-12-05. It defaults off; the legacy, batch and individual workers are mutually exclusive. It uses the same source-specific database lease as the batch worker, a shared four-second cooldown between passes and at least four seconds between Mission Museaux requests. It does not use a model or a new credential.

For up to 60 records per pass, it looks up each listing immediately before verifying the exact previously accepted image bytes, checks the official coarse French region, then extends visibility for at most 15 minutes from the lookup. An expired record can reappear only after those positive checks. A changed photo, invalid or ambiguous location, unknown status, outage or rate limit cannot extend it. An explicit source response that a listing is no longer public hides the card, but does not establish closure or reunion. Withdrawals are rechecked at each update. Attempt time is persisted separately within private source evidence so absent or failed listings cannot indefinitely starve other records; it does not extend the visible deadline. The public card does not expose it.

A newer authenticated resubmission wins over a slower lookup: an older positive check cannot replace newer evidence, and an older missing-result response cannot hide a record whose newer evidence arrived concurrently.

Progress logs contain only aggregate counts after each ten source lookups. They expose no source identifiers, exact locations, photos or personal details, and allow a release operator to verify progress before a long pass finishes.

The cap and upstream pacing impose a real capacity limit. In the synthetic 153-case fixture, with the clock advanced and two seconds of latency per request, 60 cases were visible at the end of the first pass and 75 at the end of the second; 120 distinct cases were attempted. This is a bounded recovery improvement over a zero-visible batch scenario, not evidence that all 153—or 10,000—can be visible at once. Real service latency, unavailable listings and source limits can change the result. The candidate must pass the isolated probes, full CI, release checks, rollback verification and an actual production observation before being called deployed or effective.

```sh
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh museaux-batch
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh museaux-scale
```

# Mission Museaux batch refresh candidate

**Production hold:** The batch candidate was rolled back on 2026-12-05 after the number of visible French cards fell sharply during its first pass. The earlier frozen-clock throughput result did not test simultaneous visibility. The advancing-clock fixture below demonstrates a plausible failure mode, but it does not establish the exact cause of the production observation. Do not re-enable this candidate until a replacement has passed time-aware recovery and availability tests and a new production review.

The existing individual lookup worker handles at most 30 records every five minutes. Its 15-minute visibility windows therefore cannot keep an arbitrarily large set current. The optional batch candidate uses the provider's documented `chercher_annonces` API and positive found-animal results, followed by the same official-region lookup and exact original-image byte comparison used by the existing worker. It requests at most 25 listings per page, examines at most 500 tracked records and verifies at most 150 records in one pass, oldest expiry first. A later pass starts with any older records left over.

Every Mission Museaux search or image request is separated by at least four seconds, including across page and photo calls and across separate worker passes; a 429 stops the pass. A short database lease prevents overlapping workers without holding one of the API's two pooled connections during network waits. Lease ownership is renewed before source requests and writes; if it is lost, the pass stops. At the end of a pass its shared lease retains a four-second cooldown. The lease table is created and schema-checked only when this feature is explicitly enabled. The old and new workers cannot be enabled together.

Only a positive result with the same source ID, case URL, animal kind, photo URL, photo bytes and uniquely confirmed official region can extend visibility. The visibility deadline is at most 15 minutes after the positive search result, not 15 minutes after the later image check; a result already 15 minutes old is not refreshed. An expired record may reappear only after that positive verification. Missing or duplicated results, unsupported pages, changed photos, source failures, rate limits and ambiguous locations do not extend it. A missing result is not treated as proof of closure or reunion; user withdrawals remain authoritative. The search API's documented 500-offset and 365-day limits mean some records may not be found, and a 150-record cap plus network latency does not guarantee that every case remains visible.

Run the isolated Linux/amd64 PostgreSQL tests with:

```sh
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh museaux-batch
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh museaux-scale
```

The scaling fixture models 153 synthetic records, four-second pacing and two passes. The original throughput checks freeze the source clock and cannot establish how many cards are visible simultaneously. Its 42-page worst case requires 764 seconds of pacing alone; a separate advancing-clock case adds two seconds per request and checks the number still visible when the pass finishes. Real network and processing time may exceed the 15-minute window. Both probes use isolated databases and synthetic data. The candidate defaults off and does not alter production until the reviewed package, CI and release checks have passed.

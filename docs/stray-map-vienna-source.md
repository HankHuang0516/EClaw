# Vienna found-animal source candidate

The source is the City of Vienna's [official RSS feed](https://www.wien.gv.at/fundundvergabetiere/internet/rssfeed.xml), linked from the Austrian [open-data catalogue](https://www.data.gv.at/katalog/datasets/dcb4ba1d-94c6-48b9-82c9-e315bd0e8f31). The catalogue specifies CC BY 4.0 and city attribution. Only entries currently present in the feed, identified as cats or dogs and having a city-hosted thumbnail in the exact documented path shape, can become candidates. A local reviewer must still compare the original photo to its source entry and check it for identifying or sensitive information before submission.

Each source ID has a private, stable key. Public text is a fixed German description, and location is limited to Vienna (`AT-9`); the feed's address, contact, other free text and private key are never projected. The RSS date is not assumed to be a precise observation time. The source attribution is attached to the original image; the catalogue and licence are retained as evidence. Photo bytes must still match the latest source image during handoff.

The optional `viennaRefresh` worker defaults to **off**. When explicitly enabled, it checks the bounded official feed every five minutes and extends visibility for 15 minutes only when the same source ID and image URL remain in the current feed. Duplicate IDs, missing entries, changed image URLs, invalid XML, oversized responses and source outages do not extend visibility. Withdrawal remains authoritative. A source outage or absence does not assert reunion or closure, and recovery requires a subsequent positive match. Current photo records are otherwise unchanged.

Install the locked pilot dependencies with `npm ci --ignore-scripts --omit=dev --no-audit --no-fund --prefix tools/stray-map-pilot`, then run:

```sh
node --test tools/stray-map-pilot/vienna-source.test.cjs
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh vienna-refresh
```

The second command uses the existing isolated Linux/amd64 and synthetic PostgreSQL harness. It does not use production credentials or records. The worker is a candidate until the reviewed source, exact release package, dependency lock, CI, deployment checks and production read-only health checks have all passed. Do not submit Vienna cases on the assumption this worker is active.

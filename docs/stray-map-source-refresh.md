# Official shelter source refresh

King County and Montgomery County Socrata system row IDs may change when their source data refreshes. The workers read a bounded, fixed official snapshot and match each tracked report using its existing private stable case key. A current case is refreshed only when its source status, original image bytes, permitted coarse region, and applicable custody date still match. Duplicate stable keys, incomplete snapshots, errors, changed photos, and withdrawn reports do not extend public visibility.

The original case URL remains in the evidence and fingerprint so this repair does not create a new report or alter its receipt. The current official row URL is recorded separately as `verifiedCaseUrl`. A previously expired report can become visible again only after the current source and identical image are rechecked; this does not claim an animal was adopted or reunited. Source data is not copied into public descriptions.

Isolated Linux/PostgreSQL tests: `bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh king-refresh` and `bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh montgomery-refresh`.

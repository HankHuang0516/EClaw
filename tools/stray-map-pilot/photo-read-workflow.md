# Read a public photo receipt through the existing OIDC identity

On 2026-12-04, Railway deployment `7042b117-f618-4177-974c-f3358155febd`
enabled this lookup through the existing photo read identity and its already
available `GET /photo-receipts/:id` endpoint. The exact new read workflow SHA is
`de3af072547e2c3696858712b1af2b678021d788`. The earlier read SHA
`92b16abc4090382ef9e095211922112659fb10e2` remains accepted for compatibility;
the existing photo **write** workflow stays pinned to that earlier SHA. The
candidate route for the facility map remains disabled. No new credential or role
was created, and neither read workflow can submit or withdraw reports.

An authorized existing GitHub actor may trigger a `create` event at the pinned SHA
using `refs/heads/dot-photo-read/v1/<32 lowercase hex digits>`, where the digits
are the suffix of an **already public** `photo_<32 digits>` ID. A GitHub branch
name is observable by repository readers: never place private source identifiers,
tokens, photos, personal information, or an unpublished ID there. A pre-existing
branch cannot trigger a fresh create event and must not be reused as proof of one.

For an already public ID `photo_<32 lowercase hex digits>`, use the 32-digit
suffix as the branch suffix and the **exact deployed read SHA above**. With the
existing authenticated GitHub CLI connection, a new branch can be created as
follows after replacing the placeholder:

```sh
receipt_suffix='<32 lowercase hex digits from the public photo ID>'
read_sha='de3af072547e2c3696858712b1af2b678021d788'
branch="dot-photo-read/v1/$receipt_suffix"
gh api --method POST repos/HankHuang0516/EClaw/git/refs \
  -f "ref=refs/heads/$branch" -f "sha=$read_sha"
gh run list --repo HankHuang0516/EClaw --branch "$branch" \
  --json databaseId,workflowName,status,conclusion,url
```

Inspect the matching `Stray Map Dot photo read` run. Do not treat a skipped or
failed run as a receipt. A future commit at the PR head is not automatically a
deployed workflow pin.

The run still checks the status endpoint, the read/write boundary, and statistics.
`PHOTO_RECEIPT_CHECK` contains `exists:false` for a 404, or bounded receipt
status, timestamps and Flickr storage status for a matching 200 response. Other
HTTP errors and malformed or mismatched receipts fail the run. The workflow does
not print source data or unrecognized receipt fields. The receipt's
`publicVisible` flag reflects receipt state and expiry; independently query the
anonymous photo-card and image endpoints to verify a current public projection,
because source validity and availability may also affect visibility.

For local isolated verification run:

```sh
node --test tools/stray-map-pilot/photo-read-workflow.test.cjs
```

The test executes the script embedded in the workflow with synthetic GitHub OIDC
claims and synthetic HTTP responses. It makes no production request. The live
lookup was separately verified by [run 47340175781](https://github.com/HankHuang0516/EClaw/actions/runs/47340175781),
which retrieved a previously missing public receipt without submitting a report.

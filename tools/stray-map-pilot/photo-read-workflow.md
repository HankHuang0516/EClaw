# Read a public photo receipt through the existing OIDC identity

This is a draft candidate. It does not change the deployed workflow or the
production SHA pin by itself. The existing photo read identity already permits
`GET /photo-receipts/:id`; this change adds a way for its existing GitHub Actions
workflow to request that endpoint. It does not create a credential, a new role,
or permission to submit or withdraw reports.

Once the candidate and matching server SHA pin are deployed and verified, an
authorized existing GitHub actor may trigger a `create` event at the pinned SHA
using `refs/heads/dot-photo-read/v1/<32 lowercase hex digits>`, where the digits
are the suffix of an **already public** `photo_<32 digits>` ID. A GitHub branch
name is observable by repository readers: never place private source identifiers,
tokens, photos, personal information, or an unpublished ID there. A pre-existing
branch cannot trigger a fresh create event and must not be reused as proof of one.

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
claims and synthetic HTTP responses. It makes no production request. No result
from this test demonstrates that the draft is deployed or that a real receipt
was retrieved.

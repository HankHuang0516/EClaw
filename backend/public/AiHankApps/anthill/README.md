# Formicrown legal and support pages

The game and store metadata link to these public documents:

- https://eclawbot.com/AiHankApps/anthill/privacy.html
- https://eclawbot.com/AiHankApps/anthill/support.html

These are standalone, parallel Traditional Chinese and English documents for the current 0.36.0 offline game. Both languages are always readable, including with JavaScript disabled; the language links jump to labelled sections. They deliberately do not load the EClaw portal, its account session, analytics or automatic language replacement. The approved policy text is the content source, rather than the portal translation dictionary. Existing global i18n syntax/reference checks still run unchanged.

The shared `policy.css` supports a two-column desktop layout and one-column mobile layout. Support email links open the user's mail app; these documents do not send mail, upload saves or contain forms.

## Current icon self-check, 2026-10-11

Both documents share the selected Chinese Formicrown icon. the four content-hashed `icon-<size>-game-h-<hash>.png` files (32/48/64/180px) are exact copies of the current game-H candidate exports used for Android 37 / iOS 5, with no image, colour or alpha edits. Both documents reference these new paths so the earlier immutable gold-H cache cannot mask the correction. The older unversioned files remain for previously cached documents. The actual emitted files were visually reviewed at native 32/48/64 pixels and raw/rounded 180 pixels: H is complete, recognisable, inside the artwork and clear of the title and principal ant. There is no separate row, padding, crop or composition shift.

The true no-H original is 1254×1254, SHA-256 `1eb860223f466d410a22e55b156ce92d9277705207b3542017132cff54260111`; the fixed selected `h-watermark-game-italic.png` source SHA-256 is `b33f49f2bc7e2e54bf0210e1fe8315200a639ec656003d862f2c181304cea36b`. H occupies source coordinates `(670, 225)–(1060, 615)`. Pixels outside the selected H's support match the true original. The original and source-layer evidence remain in the game project's release QA records under `IconReplacement/20261011-game-h-sidechat/`.

Scope: these newly emitted documents and icons only. This record does not approve unrelated portfolio icons or substitute for production URL/asset verification after deployment. Browser automation's temporary tab badge was not treated as the unmodified favicon. Physical installation of this web home-screen icon remains unverified.

## Icon with the title moved inward, 2026-12-25

The introduction page rounds the icon by 25%, which cut the first and last characters of the title; the H was drawn from a 180px file on high-density screens and looked like coloured blocks. The icon was made again from the true no-H original named above (same SHA-256), without generating anything: the title's own pixels were cut out, scaled to 79% and centred at (169, 1088)–(1084, 1202) of 1254×1254; the place it left was filled with soil taken from the bottom rows of the same picture. Everything above y 1035 is the original, pixel for pixel, before the H.

H self-check: the selected `brand/h-watermark-game-italic.png` keeps its place and size, `(670, 225)–(1060, 615)`, with no colour or alpha edit; it was scaled with premultiplied Lanczos and the finished picture was reduced once per size. It has no row of its own and stays clear of the title and the principal ant. The 32/48/64/180 PNG and the 360 WebP were looked at, plain and with 22.4% and 25% rounded masks: title and H complete.

`icon-360-game-h-35b35a117f85.webp` is used by the portfolio card, the trends page and the introduction page; the four PNG sizes by the documents here. The 2026-10-11 files stay for cached pages. The store listings and the installed game still have the earlier icon.

'use strict';

const fs = require('node:fs');

const original = `            title: "Stray animal sighting",
            description: "Community-submitted stray animal sighting photo. Precise EXIF/GPS metadata was removed before upload.",
            tags: "stray-animal-map animal-sighting",`;
const replacement = `            title: input.context === "external-lead" ? "Third-party animal report" : "Stray animal sighting",
            description: input.context === "external-lead"
                ? "Third-party public animal report. Precise EXIF/GPS metadata was removed before upload."
                : "Community-submitted stray animal sighting photo. Precise EXIF/GPS metadata was removed before upload.",
            tags: input.context === "external-lead" ? "stray-animal-map external-animal-report" : "stray-animal-map animal-sighting",`;

function prepare(source) {
    if (source.split(original).length !== 2 || source.includes(replacement)) throw Error('FLICKR_RUNTIME_ANCHOR_MISMATCH');
    return source.replace(original, replacement);
}

if (require.main === module) {
    if (process.argv.length !== 3) throw Error('EXPECTED_FLICKR_RUNTIME_PATH');
    const path = process.argv[2];
    fs.writeFileSync(path, prepare(fs.readFileSync(path, 'utf8')));
}
module.exports = { prepare };

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare } = require('./prepare-flickr-runtime.cjs');

test('preserves native Flickr labels and adds third-party labels only at the known runtime anchor', () => {
    const source = `before
            title: "Stray animal sighting",
            description: "Community-submitted stray animal sighting photo. Precise EXIF/GPS metadata was removed before upload.",
            tags: "stray-animal-map animal-sighting",
after`;
    const changed = prepare(source);
    assert.match(changed, /input.context === "external-lead"/);
    assert.match(changed, /Third-party animal report/);
    assert.match(changed, /: "Stray animal sighting"/);
    assert.throws(() => prepare(changed), /FLICKR_RUNTIME_ANCHOR_MISMATCH/);
    assert.throws(() => prepare('unexpected runtime'), /FLICKR_RUNTIME_ANCHOR_MISMATCH/);
});

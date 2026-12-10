'use strict';

const { createHash } = require('node:crypto');
const { LIMITS, LICENSES, MIME_TYPES, canonicalSourceURL, validateTip, parseBody } = require('../stray-map-intake/contract');
const { MAX_CASE_EVIDENCE_AGE_MS } = require('../stray-map-intake/scheduled-photo-contract.cjs');
const { SOURCE, allowPayload } = require('./dot-identity.cjs');

const BODY_LIMIT = 4 * Math.ceil(LIMITS.imageBytes / 3) + LIMITS.jsonBytes;
const sha = input => createHash('sha256').update(input).digest('hex');
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const captureChecks = ['originalCapture', 'sameAnimalConfirmed', 'animalRecognizable', 'noFacesOrPlates', 'noPersonalData', 'noSensitiveVisualLocation'];
const denied = (error, status = 422) => ({ status, error });
const CASE_URL_PREFIX = `${SOURCE.origin}/resource/azpa-gwmk/`;
const SYSTEM_CASE_ID = /^row-[a-z\d]{4}[-._~][a-z\d]{4}[-._~][a-z\d]{4}\.json$/;
const IDENTIFYING_FEATURES = Object.freeze({
    BLACK_COAT: 'Black coat', WHITE_COAT: 'White coat', BROWN_COAT: 'Brown coat', TAN_COAT: 'Tan coat',
    GRAY_COAT: 'Gray coat', ORANGE_COAT: 'Orange coat', BRINDLE_COAT: 'Brindle coat', TABBY_COAT: 'Tabby coat',
    WHITE_CHEST: 'White chest', WHITE_PAWS: 'White paws', WHITE_MUZZLE: 'White muzzle',
    DARK_MASK: 'Dark facial markings', MISMATCHED_EYES: 'Different eye colors',
});
const OFFICIAL_CLAIM_METHOD = 'KING_COUNTY_LOST_PET';
const TAIWAN_CLAIM_METHOD = 'TAIWAN_SHELTER_SEARCH';
const TAIWAN_DATASET_URL = 'https://data.gov.tw/dataset/85903';
const MONTGOMERY_CLAIM_METHOD = 'MONTGOMERY_LOST_PET';
const MONTGOMERY_CASE_PREFIX = 'https://data.montgomerycountymd.gov/resource/e54u-qx42/';

function isPublicCaseURL(url) {
    return typeof url === 'string' && url.startsWith(CASE_URL_PREFIX)
        && SYSTEM_CASE_ID.test(url.slice(CASE_URL_PREFIX.length)) && canonicalSourceURL(url) === url;
}

function isSourceCaseURL(url) {
    return isPublicCaseURL(url) || (typeof url === 'string' && url.startsWith(CASE_URL_PREFIX)
        && /^[-_a-z\d]+(?:\.json)?$/i.test(url.slice(CASE_URL_PREFIX.length)) && canonicalSourceURL(url) === url);
}

function validPublicDetails(details, caseUrl, global = false) {
    const keys = ['features', 'publishCaseLink', 'claimMethod'];
    if (Object.hasOwn(details ?? {}, 'caseReference')) keys.push('caseReference');
    const montgomery = global && typeof caseUrl === 'string' && caseUrl.startsWith(MONTGOMERY_CASE_PREFIX)
        && SYSTEM_CASE_ID.test(caseUrl.slice(MONTGOMERY_CASE_PREFIX.length)) && canonicalSourceURL(caseUrl) === caseUrl;
    return exact(details, keys)
        && Array.isArray(details.features) && details.features.length <= 5
        && details.features.every(code => typeof code === 'string' && Object.hasOwn(IDENTIFYING_FEATURES, code))
        && new Set(details.features).size === details.features.length
        && (details.publishCaseLink === false || (details.publishCaseLink === true
            && (global ? canonicalSourceURL(caseUrl) === caseUrl : isPublicCaseURL(caseUrl))))
        && (details.claimMethod === null || (!global && details.claimMethod === OFFICIAL_CLAIM_METHOD)
            || (global && caseUrl === TAIWAN_DATASET_URL && details.claimMethod === TAIWAN_CLAIM_METHOD)
            || (montgomery && details.claimMethod === MONTGOMERY_CLAIM_METHOD))
        && (!Object.hasOwn(details, 'caseReference') || (global && caseUrl === TAIWAN_DATASET_URL
            && typeof details.caseReference === 'string' && /^(?=.*[A-Z])[A-Z0-9-]{1,32}$/.test(details.caseReference))
            || (montgomery && typeof details.caseReference === 'string' && /^A\d{1,12}$/.test(details.caseReference)));
}

function isPublicText(value) {
    return typeof value === 'string' && !/(?:[<>]|https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|@[a-z\d_]{2,}|\+?\d[\d ()-]{7,}\d|\d{1,3}\.\d{3,}\s*[,，]\s*-?\d{1,3}\.\d{3,})/i
        .test(value.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ''));
}

function readableAttribution(value) {
    return typeof value === 'string' && value === value.trim() && value.length >= 1 && value.length <= 100
        && /^[\p{L}\p{N}\p{M} .,'’&()–-]+$/u.test(value) && !/\d[\d .()-]{6,}\d/.test(value);
}

function validatePhotoSubmission(raw, { type = 'application/json', encoding = 'identity', now, key } = {}) {
    const parsed = parseBody(raw, type, encoding, BODY_LIMIT);
    if (!parsed.success) return denied(parsed.error, parsed.status);
    const hasPublicDetails = Object.hasOwn(parsed.value ?? {}, 'publicDetails');
    const envelope = ['tip', 'sourceEvidence', 'photo'];
    if (hasPublicDetails) envelope.push('publicDetails');
    if (!exact(parsed.value, envelope)) return denied('INVALID_PHOTO_SUBMISSION');
    const { tip, sourceEvidence, photo, publicDetails } = parsed.value;
    const legacy = tip?.source?.publisherId === SOURCE.publisherId && tip?.source?.datasetId === SOURCE.datasetId;
    const url = sourceEvidence?.caseUrl;
    if (typeof url !== 'string' || canonicalSourceURL(url) !== url || (legacy && !isSourceCaseURL(url))) {
        return denied('SOURCE_ACTIVE_PROOF_REQUIRED', 403);
    }
    const sourcePolicy = legacy ? SOURCE : { publisherId: tip?.source?.publisherId, datasetId: tip?.source?.datasetId,
        verified: true, origin: new URL(url).origin, pathPrefix: '/source/', allowedRegions: [tip?.location?.regionCode] };
    const checked = validateTip(Buffer.from(JSON.stringify(tip)), { submittedAt: now, sourcePolicy, verifiedUploads: [] });
    if (!checked.success) return denied(checked.error, checked.status);
    if (tip.schemaVersion !== 3 || tip.source.url !== null || checked.review.mapPolicy === 'NEVER' || tip.photos.length
        || (legacy ? !allowPayload(checked.canonicalPayload) : !['DOG', 'CAT', 'OTHER_STRAY'].includes(tip.animal.kind)
            || !['FOUND', 'SIGHTING'].includes(tip.report.type) || !isPublicText(tip.display.title)
            || !isPublicText(tip.display.description))
        || key !== tip.source.recordKey) return denied('PHOTO_TIP_SCOPE_REJECTED', 403);

    const evidenceKeys = ['status', 'checkedAt', 'caseUrl', 'recordKey'];
    if (Object.hasOwn(sourceEvidence ?? {}, 'photoUrl')) evidenceKeys.push('photoUrl');
    if (!exact(sourceEvidence, evidenceKeys) || sourceEvidence.status !== 'ACTIVE'
        || sourceEvidence.recordKey !== tip.source.recordKey) return denied('SOURCE_ACTIVE_PROOF_REQUIRED', 403);
    if (Object.hasOwn(sourceEvidence, 'photoUrl') && (typeof sourceEvidence.photoUrl !== 'string'
        || canonicalSourceURL(sourceEvidence.photoUrl) !== sourceEvidence.photoUrl)) return denied('SOURCE_PHOTO_URL_INVALID', 403);
    const checkedAt = Date.parse(sourceEvidence.checkedAt), time = Date.parse(now);
    if (!Number.isFinite(checkedAt) || new Date(checkedAt).toISOString() !== sourceEvidence.checkedAt
        || checkedAt > time || time - checkedAt >= MAX_CASE_EVIDENCE_AGE_MS) return denied('SOURCE_ACTIVE_PROOF_EXPIRED', 403);
    if (hasPublicDetails && !validPublicDetails(publicDetails, sourceEvidence.caseUrl, !legacy)) return denied('INVALID_PHOTO_PUBLIC_DETAILS');

    if (!exact(photo, ['content', 'mime', 'sha256', 'rights', 'verification']) || typeof photo.content !== 'string'
        || !MIME_TYPES.includes(photo.mime) || typeof photo.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(photo.sha256)) return denied('ORIGINAL_IMAGE_BYTES_REQUIRED');
    if (!exact(photo.verification, ['recordKey', 'originalSha256', ...captureChecks])
        || photo.verification.recordKey !== tip.source.recordKey || photo.verification.originalSha256 !== photo.sha256
        || !captureChecks.every(check => photo.verification[check] === true)) return denied('PHOTO_VERIFICATION_REQUIRED', 403);
    const rights = photo.rights;
    if (rights !== null && (!exact(rights, ['license', 'credit', 'permissionUrl', 'creditUrl', 'permitsRedaction', 'creditApprovedForPublic'])
        || !LICENSES.includes(rights.license) || !readableAttribution(rights.credit)
        || typeof rights.permissionUrl !== 'string' || canonicalSourceURL(rights.permissionUrl) !== rights.permissionUrl
        || (rights.creditUrl !== null && (typeof rights.creditUrl !== 'string' || canonicalSourceURL(rights.creditUrl) !== rights.creditUrl))
        || (rights.license === 'CC_BY_4_0' && rights.creditUrl === null)
        || rights.permitsRedaction !== true || rights.creditApprovedForPublic !== true)) return denied('PHOTO_REPUBLICATION_RIGHTS_REQUIRED', 403);
    const original = Buffer.from(photo.content, 'base64');
    if (!original.length || original.length > LIMITS.imageBytes || original.toString('base64') !== photo.content
        || sha(original) !== photo.sha256) return denied('ORIGINAL_IMAGE_HASH_MISMATCH');

    // Public details can change with newer source evidence without creating another case.
    const fingerprint = sha(JSON.stringify([checked.payloadHash, sourceEvidence.caseUrl, photo.sha256,
        rights?.license ?? null, rights?.credit ?? null, rights?.permissionUrl ?? null, rights?.creditUrl ?? null]));
    return { success: true, original, mime: photo.mime, fingerprint, picture: {
        originalSha256: photo.sha256, verification: photo.verification, rights, sourceEvidence,
        ...(hasPublicDetails && { publicDetails }),
    }, tip: checked.canonicalPayload, visibleUntil: new Date(checkedAt + MAX_CASE_EVIDENCE_AGE_MS).toISOString() };
}

module.exports = { BODY_LIMIT, IDENTIFYING_FEATURES, OFFICIAL_CLAIM_METHOD, TAIWAN_CLAIM_METHOD, MONTGOMERY_CLAIM_METHOD, validPublicDetails, validatePhotoSubmission, sha };

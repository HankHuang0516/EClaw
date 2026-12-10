'use strict';

const { createHash } = require('node:crypto');
const { uniqueDistricts } = require('./tw-unique-districts.json');
const DISTRICTS = Object.entries(uniqueDistricts);

const DATASET_URL = 'https://data.gov.tw/dataset/85903';
const API_URL = 'https://data.moa.gov.tw/Service/OpenData/TransService.aspx?UnitId=QcbUEzN6E6DL';
const COUNTIES = [
    [['臺北市', '台北市'], 'TW-TPE'], [['新北市'], 'TW-NWT'], [['桃園市'], 'TW-TAO'],
    [['臺中市', '台中市'], 'TW-TXG'], [['臺南市', '台南市'], 'TW-TNN'], [['高雄市'], 'TW-KHH'],
    [['基隆市'], 'TW-KEE'], [['新竹市'], 'TW-HSZ'], [['嘉義市'], 'TW-CYI'], [['新竹縣'], 'TW-HSQ'],
    [['苗栗縣'], 'TW-MIA'], [['彰化縣'], 'TW-CHA'], [['南投縣'], 'TW-NAN'], [['雲林縣'], 'TW-YUN'],
    [['嘉義縣'], 'TW-CYQ'], [['屏東縣'], 'TW-PIF'], [['宜蘭縣'], 'TW-ILA'], [['花蓮縣'], 'TW-HUA'],
    [['臺東縣', '台東縣'], 'TW-TTT'], [['澎湖縣'], 'TW-PEN'], [['金門縣'], 'TW-KIN'], [['連江縣'], 'TW-LIE'],
];
const UNKNOWN = Object.freeze({ precision: 'UNKNOWN', value: null, timeZone: null });

// Pure adapter. Fetch the official snapshot separately and recheck its status before submission.
function prepareMoa(row) {
    if (!row || row.animal_status !== 'OPEN' || !['狗', '貓'].includes(row.animal_kind)
        || !/^\d{1,20}$/.test(String(row.animal_id ?? '')) || typeof row.animal_foundplace !== 'string'
        || typeof row.album_file !== 'string') return null;
    const counties = COUNTIES.filter(([names]) => names.some(name => row.animal_foundplace.includes(name)));
    if (counties.length > 1) return null;
    const place = row.animal_foundplace.trim().replaceAll('台', '臺');
    const districts = counties.length ? [] : DISTRICTS.filter(([name]) => place.startsWith(name));
    const regions = counties.length ? [counties[0][1]] : [...new Set(districts.map(([, region]) => region))];
    if (regions.length !== 1) return null;
    let image;
    try { image = new URL(row.album_file); } catch { return null; }
    if (image.protocol !== 'https:' || image.username || image.password || image.port
        || !['www.pet.gov.tw', 'asms.coa.gov.tw'].includes(image.hostname)) return null;
    const recordKey = createHash('sha256').update(JSON.stringify(['tw-moa', 'animal-shelter', String(row.animal_id)])).digest('hex');
    const kind = row.animal_kind === '狗' ? 'DOG' : 'CAT';
    const caseReference = typeof row.animal_subid === 'string' && /^(?=.*[A-Z])[A-Z0-9-]{1,32}$/.test(row.animal_subid)
        ? row.animal_subid : null;
    return {
        recordKey,
        imageUrl: image.href,
        tip: {
            schemaVersion: 3, thirdParty: true, selfWitness: false,
            source: { publisherId: 'tw-moa', datasetId: 'animal-shelter', recordKey, url: null, publishedAt: UNKNOWN },
            observation: UNKNOWN,
            animal: { kind, count: null, condition: 'UNKNOWN' },
            location: { countryCode: 'TW', regionCode: regions[0], sensitivity: 'NONE' },
            display: { locale: 'zh-TW', title: `收容所公告的${row.animal_kind}`,
                description: '農業部資料列出此動物的拾獲地及開放認領養狀態。' },
            photos: [],
            report: { type: 'FOUND', locationMeaning: 'FOUND_AT', custody: { status: 'UNKNOWN', asOf: UNKNOWN } },
        },
        sourceEvidence: { caseUrl: DATASET_URL, recordKey, photoUrl: image.href },
        publicDetails: { features: [], publishCaseLink: true, claimMethod: 'TAIWAN_SHELTER_SEARCH',
            ...(caseReference && { caseReference }) },
    };
}

module.exports = { API_URL, DATASET_URL, prepareMoa };

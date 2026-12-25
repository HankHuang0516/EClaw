/* Names and approximate centres for the coarse regions that public cards carry.
   A centre is the middle of a county, state or region. It is never where an animal was found. */
(() => {
    'use strict';
    // code: [latitude, longitude, local or English name, zh-Hant, zh-Hans]
    const SUBDIVISIONS = {
        TW: {
            TPE: [25.04, 121.56, 'Taipei City', '台北市', '台北市'], NWT: [24.95, 121.45, 'New Taipei City', '新北市', '新北市'],
            KEE: [25.13, 121.74, 'Keelung City', '基隆市', '基隆市'], TAO: [24.93, 121.22, 'Taoyuan City', '桃園市', '桃园市'],
            HSZ: [24.80, 120.97, 'Hsinchu City', '新竹市', '新竹市'], HSQ: [24.70, 121.13, 'Hsinchu County', '新竹縣', '新竹县'],
            MIA: [24.49, 120.94, 'Miaoli County', '苗栗縣', '苗栗县'], TXG: [24.23, 120.80, 'Taichung City', '台中市', '台中市'],
            CHA: [24.00, 120.48, 'Changhua County', '彰化縣', '彰化县'], NAN: [23.84, 120.98, 'Nantou County', '南投縣', '南投县'],
            YUN: [23.71, 120.39, 'Yunlin County', '雲林縣', '云林县'], CYI: [23.48, 120.45, 'Chiayi City', '嘉義市', '嘉义市'],
            CYQ: [23.45, 120.57, 'Chiayi County', '嘉義縣', '嘉义县'], TNN: [23.14, 120.25, 'Tainan City', '台南市', '台南市'],
            KHH: [22.75, 120.42, 'Kaohsiung City', '高雄市', '高雄市'], PIF: [22.55, 120.62, 'Pingtung County', '屏東縣', '屏东县'],
            ILA: [24.60, 121.64, 'Yilan County', '宜蘭縣', '宜兰县'], HUA: [23.76, 121.39, 'Hualien County', '花蓮縣', '花莲县'],
            TTT: [22.90, 121.05, 'Taitung County', '台東縣', '台东县'], PEN: [23.57, 119.61, 'Penghu County', '澎湖縣', '澎湖县'],
            KIN: [24.44, 118.37, 'Kinmen County', '金門縣', '金门县'], LIE: [26.16, 119.95, 'Lienchiang County', '連江縣', '连江县'],
        },
        FR: {
            ARA: [45.45, 4.39, 'Auvergne-Rhône-Alpes'], BFC: [47.28, 4.99, 'Bourgogne-Franche-Comté'], BRE: [48.20, -2.93, 'Bretagne'],
            CVL: [47.75, 1.68, 'Centre-Val de Loire'], COR: [42.15, 9.11, 'Corse'], GES: [48.70, 5.50, 'Grand Est'],
            HDF: [49.97, 2.77, 'Hauts-de-France'], IDF: [48.85, 2.35, 'Île-de-France'], NOR: [49.12, 0.11, 'Normandie'],
            NAQ: [45.19, 0.20, 'Nouvelle-Aquitaine'], OCC: [43.89, 2.04, 'Occitanie'], PDL: [47.48, -0.82, 'Pays de la Loire'],
            PAC: [43.95, 6.06, 'Provence-Alpes-Côte d’Azur'],
            GP: [16.25, -61.55, 'Guadeloupe'], MQ: [14.64, -61.02, 'Martinique'], GF: [3.93, -53.13, 'Guyane'],
            RE: [-21.12, 55.53, 'La Réunion'], YT: [-12.83, 45.17, 'Mayotte'],
        },
        AT: {
            1: [47.50, 16.42, 'Burgenland'], 2: [46.75, 13.85, 'Kärnten'], 3: [48.22, 15.76, 'Niederösterreich'],
            4: [48.14, 14.02, 'Oberösterreich'], 5: [47.42, 13.25, 'Salzburg'], 6: [47.25, 15.17, 'Steiermark'],
            7: [47.22, 11.40, 'Tirol'], 8: [47.25, 9.90, 'Vorarlberg'], 9: [48.21, 16.37, 'Wien'],
        },
        US: {
            AL: [32.81, -86.79, 'Alabama'], AK: [61.37, -152.40, 'Alaska'], AZ: [33.73, -111.43, 'Arizona'], AR: [34.97, -92.37, 'Arkansas'],
            CA: [36.12, -119.68, 'California'], CO: [39.06, -105.31, 'Colorado'], CT: [41.60, -72.76, 'Connecticut'], DE: [39.32, -75.51, 'Delaware'],
            DC: [38.90, -77.03, 'District of Columbia'], FL: [27.77, -81.69, 'Florida'], GA: [33.04, -83.64, 'Georgia'], HI: [21.09, -157.50, 'Hawaii'],
            ID: [44.24, -114.48, 'Idaho'], IL: [40.35, -88.99, 'Illinois'], IN: [39.85, -86.26, 'Indiana'], IA: [42.01, -93.21, 'Iowa'],
            KS: [38.53, -96.73, 'Kansas'], KY: [37.67, -84.67, 'Kentucky'], LA: [31.17, -91.87, 'Louisiana'], ME: [44.69, -69.38, 'Maine'],
            MD: [39.06, -76.80, 'Maryland'], MA: [42.23, -71.53, 'Massachusetts'], MI: [43.33, -84.54, 'Michigan'], MN: [45.69, -93.90, 'Minnesota'],
            MS: [32.74, -89.68, 'Mississippi'], MO: [38.46, -92.29, 'Missouri'], MT: [46.92, -110.45, 'Montana'], NE: [41.13, -98.27, 'Nebraska'],
            NV: [38.31, -117.06, 'Nevada'], NH: [43.45, -71.56, 'New Hampshire'], NJ: [40.30, -74.52, 'New Jersey'], NM: [34.84, -106.25, 'New Mexico'],
            NY: [42.17, -74.95, 'New York'], NC: [35.63, -79.81, 'North Carolina'], ND: [47.53, -99.78, 'North Dakota'], OH: [40.39, -82.76, 'Ohio'],
            OK: [35.57, -96.93, 'Oklahoma'], OR: [44.57, -122.07, 'Oregon'], PA: [40.59, -77.21, 'Pennsylvania'], RI: [41.68, -71.51, 'Rhode Island'],
            SC: [33.86, -80.95, 'South Carolina'], SD: [44.30, -99.44, 'South Dakota'], TN: [35.75, -86.69, 'Tennessee'], TX: [31.05, -97.56, 'Texas'],
            UT: [40.15, -111.86, 'Utah'], VT: [44.05, -72.71, 'Vermont'], VA: [37.77, -78.17, 'Virginia'], WA: [47.40, -121.49, 'Washington'],
            WV: [38.49, -80.95, 'West Virginia'], WI: [44.27, -89.62, 'Wisconsin'], WY: [42.76, -107.30, 'Wyoming'],
        },
    };
    // ISO 3166-2 has two spellings for these places and a source may send either; both mean the same row.
    const ALIASES = { FR: { '20R': 'COR', 971: 'GP', 972: 'MQ', 973: 'GF', 974: 'RE', 976: 'YT' } };
    // Used only when a card names a country but not a region this table knows.
    const COUNTRIES = {
        TW: [23.7, 121.0], FR: [46.6, 2.4], US: [39.8, -98.6], AT: [47.6, 14.1], JP: [36.2, 138.3], KR: [36.4, 127.9], GB: [54.0, -2.5],
        DE: [51.2, 10.4], ES: [40.2, -3.6], IT: [42.8, 12.8], CA: [56.1, -106.3], AU: [-25.3, 133.8], NZ: [-41.5, 172.8], TH: [15.1, 101.0],
        VN: [16.2, 107.8], ID: [-2.5, 118.0], MY: [4.2, 102.0], SG: [1.35, 103.8], PH: [12.9, 121.8], HK: [22.35, 114.15], MO: [22.16, 113.56], CN: [35.9, 104.2],
        IN: [21.1, 78.0], BR: [-10.8, -52.9], MX: [23.6, -102.5], NL: [52.2, 5.3], BE: [50.6, 4.7], CH: [46.8, 8.2], SE: [62.2, 16.6],
        NO: [61.2, 9.0], DK: [56.0, 10.0], FI: [64.5, 26.0], PL: [52.1, 19.4], PT: [39.6, -8.0], IE: [53.2, -8.0], CZ: [49.8, 15.5],
        HU: [47.2, 19.4], GR: [39.1, 22.9], TR: [39.0, 35.2], IL: [31.4, 35.0], ZA: [-29.0, 25.1], AR: [-34.0, -64.0], CL: [-35.7, -71.5],
    };
    // [south, west, north, east] of each country above, for showing the whole of it on the map. Rounded outwards, and
    // without far-off territories (Hawaii, French Guiana), which would leave the country itself too small to see.
    const BOUNDS = {
        TW: [21.89, 119.3, 25.31, 122.05], FR: [42.3, -4.9, 51.1, 8.3], US: [24.5, -124.8, 49.4, -66.9], AT: [46.35, 9.5, 49.05, 17.2],
        JP: [24.0, 122.9, 45.6, 146.0], KR: [33.1, 125.9, 38.65, 129.6], GB: [49.9, -8.2, 60.9, 1.8], DE: [47.25, 5.85, 55.1, 15.05],
        ES: [35.9, -9.4, 43.8, 4.4], IT: [36.6, 6.6, 47.1, 18.55], CA: [41.7, -141.0, 70.0, -52.6], AU: [-43.7, 113.1, -10.6, 153.7],
        NZ: [-47.3, 166.4, -34.4, 178.6], TH: [5.6, 97.3, 20.5, 105.7], VN: [8.5, 102.1, 23.4, 109.5], ID: [-11.0, 95.0, 6.0, 141.1],
        MY: [0.85, 99.6, 7.4, 119.3], SG: [1.2, 103.6, 1.48, 104.05], PH: [4.6, 116.9, 19.6, 126.6], HK: [22.15, 113.83, 22.57, 114.45],
        MO: [22.1, 113.52, 22.22, 113.6], CN: [18.1, 73.5, 53.6, 134.8], IN: [6.7, 68.1, 35.6, 97.4], BR: [-33.8, -74.0, 5.3, -34.8],
        MX: [14.5, -117.2, 32.8, -86.7], NL: [50.75, 3.35, 53.6, 7.25], BE: [49.5, 2.5, 51.5, 6.4], CH: [45.8, 5.95, 47.85, 10.5],
        SE: [55.3, 11.0, 69.1, 24.2], NO: [57.9, 4.5, 71.2, 31.1], DK: [54.5, 8.0, 57.8, 15.2], FI: [59.8, 20.5, 70.1, 31.6],
        PL: [49.0, 14.1, 54.85, 24.2], PT: [36.95, -9.55, 42.2, -6.15], IE: [51.4, -10.55, 55.4, -5.95], CZ: [48.55, 12.1, 51.1, 18.9],
        HU: [45.7, 16.1, 48.6, 22.9], GR: [34.8, 19.3, 41.8, 28.3], TR: [35.8, 25.6, 42.2, 44.8], IL: [29.5, 34.2, 33.35, 35.9],
        ZA: [-34.9, 16.4, -22.1, 32.9], AR: [-55.1, -73.6, -21.8, -53.6], CL: [-55.9, -75.7, -17.5, -66.4],
    };
    // Where a visitor is when their country is not in the table above: the continent, by its UN M49 number, or the
    // inhabited world. Corners as above, wide enough to recognise.
    const AREAS = {
        '150': [34.5, -11.0, 71.2, 41.0], 142: [-11.0, 35.0, 55.0, 146.0], '002': [-35.0, -18.0, 37.5, 52.0],
        '019': [-56.0, -130.0, 60.0, -34.0], '009': [-48.0, 112.0, -5.0, 180.0], '001': [-44.0, -160.0, 66.0, 155.0],
    };
    const ZONE_AREAS = { Europe: '150', Asia: '142', Africa: '002', America: '019', Australia: '009', Pacific: '009' };
    const text = value => typeof value === 'string' ? value.trim() : '';
    const own = (table, name) => Boolean(table) && Object.hasOwn(table, name);
    const COUNTRY_CODE = /^[A-Z]{2}$/;

    function parts(card) {
        const country = text(card?.location?.countryCode).toUpperCase();
        if (!COUNTRY_CODE.test(country)) return { country: '', sub: '' };
        const region = text(card?.location?.regionCode).toUpperCase();
        let sub = region.startsWith(`${country}-`) ? region.slice(country.length + 1) : '';
        if (own(ALIASES[country], sub)) sub = ALIASES[country][sub];
        // A code this table has no name for is filed under its country: one group, one thumbnail, one label,
        // instead of several groups that would all be shown under the same country name.
        return { country, sub: own(SUBDIVISIONS[country], sub) ? sub : '' };
    }
    // Stable identity for filters and map groups, for example "TW/NWT", or "FR/" when only the country is known.
    function key(card) { const p = parts(card); return p.country ? `${p.country}/${p.sub}` : ''; }
    function split(regionKey) { const [country = '', sub = ''] = text(regionKey).split('/'); return { country, sub }; }
    function row(regionKey) { const p = split(regionKey); return own(SUBDIVISIONS[p.country], p.sub) ? SUBDIVISIONS[p.country][p.sub] : null; }

    function countryName(country, locale) {
        if (!COUNTRY_CODE.test(country)) return '';
        try { return new Intl.DisplayNames([locale], { type: 'region' }).of(country) || country; } catch (_) { return country; }
    }
    function regionName(regionKey, locale) {
        const found = row(regionKey);
        if (!found) return '';
        if (locale === 'zh-Hant' && found[3]) return found[3];
        if (locale === 'zh-Hans' && found[4]) return found[4];
        return found[2];
    }
    // "新北市" in lists; "台灣 · 新北市" where the country is not obvious from context.
    function label(regionKey, locale, { withCountry = false } = {}) {
        const p = split(regionKey), country = countryName(p.country, locale), region = regionName(regionKey, locale);
        if (!region) return country;
        return withCountry && country ? `${country} · ${region}` : region;
    }
    function centre(regionKey) {
        const found = row(regionKey);
        if (found) return [found[0], found[1]];
        const p = split(regionKey);
        return own(COUNTRIES, p.country) ? COUNTRIES[p.country] : null;
    }
    // The corners of a whole country or area, as [[south, west], [north, east]]; null for a country this table does not have.
    function bounds(place) {
        const corners = own(BOUNDS, place) ? BOUNDS[place] : own(AREAS, place) ? AREAS[place] : null;
        return corners && [[corners[0], corners[1]], [corners[2], corners[3]]];
    }
    // The counties of Taiwan, north to south, and the one a marked animal's city names: "台北市" and "臺北市" are "TW/TPE".
    // The marked animals of other countries do not say which region they are in.
    const TAIWAN = Object.keys(SUBDIVISIONS.TW).map(sub => `TW/${sub}`);
    const isCounty = regionKey => TAIWAN.includes(regionKey);
    const isArea = place => own(AREAS, place);
    // The country a clock's time zone belongs to ("Asia/Taipei" is Taiwan): '' when it is none of the table's, null when
    // the browser cannot tell.
    function countryOfZone(zone) {
        for (const country of Object.keys(BOUNDS)) {
            let zones;
            try { const place = new Intl.Locale(`und-${country}`); zones = place.getTimeZones?.() || place.timeZones; } catch (_) { return null; }
            if (!zones) return null;
            if (zones.includes(zone)) return country;
        }
        return '';
    }
    // Where the visitor is: always a country or an area this table can show. The clock knows best: a browser set to
    // English in Taipei is still in Taiwan, and one in Kyiv is in Europe, though the table does not have Ukraine. The
    // language decides only when the clock says nothing, or the browser cannot tell whose time zone it is.
    function placeOf(zone, language) {
        const country = countryOfZone(zone), start = text(zone).split('/')[0], area = own(ZONE_AREAS, start) ? ZONE_AREAS[start] : '';
        if (country) return country;
        if (country === '' && area) return area;
        try { const spoken = new Intl.Locale(language).maximize().region; if (own(BOUNDS, spoken)) return spoken; } catch (_) { /* no language to go by */ }
        return area || '001';
    }
    // Every spelling a person might type into search for this region.
    function searchTerms(regionKey) {
        const found = row(regionKey), p = split(regionKey), terms = [p.country];
        if (found) {
            const codes = [p.sub, ...Object.entries(ALIASES[p.country] || {}).filter(([, target]) => target === p.sub).map(([alias]) => alias)];
            for (const code of codes) terms.push(code, `${p.country}-${code}`);
            terms.push(found[2], found[3], found[4]);
        }
        for (const locale of ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'th', 'vi', 'id']) terms.push(countryName(p.country, locale));
        return terms.filter(Boolean);
    }
    window.StrayMapRegions = Object.freeze({ key, split, label, regionName, countryName, centre, bounds, TAIWAN, isCounty, isArea, countryOfZone, placeOf, searchTerms });
})();

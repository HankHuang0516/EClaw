const fs = require('fs');
const path = require('path');

// The app's entity card showed "14340/100 XP" with a full bar (it fell back to a
// fixed 100 because the API never sent `xpForNextLevel`), and printed the last
// message in #E0E0E0 on a light card. These guards run in Backend CI because the
// ios-app Jest suite is not part of CI.

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function pick(source, pattern, what) {
    const match = source.match(pattern);
    if (!match) throw new Error(`${what} not found; update this test together with the source`);
    return match[0];
}

describe('entity card XP matches backend and Web', () => {
    const backend = read('backend', 'index.js');
    const { calculateLevel, progress: backendProgress } = new Function(`
        ${pick(backend, /function xpForLevel\(level\) \{[\s\S]*?\n\}/, 'backend xpForLevel')}
        ${pick(backend, /function calculateLevel\(xp\) \{[\s\S]*?\n\}/, 'backend calculateLevel')}
        ${pick(backend, /function _getXpProgress\(xp\) \{[\s\S]*?\n\}/, 'backend _getXpProgress')}
        return { calculateLevel, progress: _getXpProgress };
    `)();
    const web = new Function(`
        ${pick(read('backend', 'public', 'portal', 'dashboard.html'), /function getXpDisplay\(entity\) \{[\s\S]*?\n {8}\}/, 'Web getXpDisplay')}
        return getXpDisplay;
    `)();
    // Drop the few type annotations so the module runs without a TS toolchain.
    const app = new Function(`
        ${read('ios-app', 'services', 'xpProgress.ts').replace(/\?: number/g, '').replace(/: number/g, '').replace(/^export /gm, '')}
        return getXpProgress;
    `)();

    test.each([
        [14340, 12, 2240, 2300],
        [26555, 17, 955, 3300],
        [7530, 9, 1130, 1700],
    ])('%i XP at Lv.%i reads %i/%i', (xp, level, xpInLevel, xpNeeded) => {
        expect(app(xp, level)).toEqual({ level, xpInLevel, xpNeeded, progress: xpInLevel / xpNeeded });
    });

    test('agrees with backend and Web from 0 XP up, including level boundaries', () => {
        for (const xp of [0, 1, 99, 100, 101, 399, 400, 14399, 14400, 999999, 1000000, 123456789]) {
            const level = calculateLevel(xp);
            const expected = backendProgress(xp);
            const shown = app(xp, level);
            expect([shown.level, shown.xpInLevel, shown.xpNeeded, shown.progress])
                .toEqual([expected.level, expected.currentLevelXp, expected.nextLevelXp, expected.progress]);
            const onWeb = web({ xp, level });
            expect([shown.level, shown.xpInLevel, shown.xpNeeded]).toEqual([onWeb.level, onWeb.xpInLevel, onWeb.xpNeeded]);
        }
    });

    test('missing or zero level is worked out from XP; bar stays within 0-100%', () => {
        expect(app(undefined, undefined)).toEqual({ level: 1, xpInLevel: 0, xpNeeded: 100, progress: 0 });
        expect(app(0, 0)).toEqual({ level: 1, xpInLevel: 0, xpNeeded: 100, progress: 0 });
        expect(app(14340, 0).level).toBe(12);
        expect(app(50, 3).progress).toBe(0);
        expect(app(14340, 1).progress).toBe(1);
    });

    test('EntityCard renders the computed values', () => {
        const card = read('ios-app', 'components', 'EntityCard.tsx');
        expect(card).toMatch(/getXpProgress\(entity\.xp, entity\.level\)/);
        expect(card).toMatch(/\{xpInLevel\}\/\{xpNeeded\} XP/);
        expect(card).not.toMatch(/xpForNextLevel/);
    });
});

describe('app text stays readable in light and dark theme', () => {
    const tsxFiles = ['app', 'components'].flatMap(dir =>
        fs.readdirSync(path.join(ROOT, 'ios-app', dir), { recursive: true })
            .filter(file => file.endsWith('.tsx'))
            .map(file => path.join('ios-app', dir, file)));

    // `color:` / `textColor=` holding a quoted literal or a fixed palette entry.
    const FIXED_TEXT_COLOR = /(?<![\w-])(?:color:|textColor=)[^,}\n]*(?:['"`](?:#|rgb|hsl|[a-z]+['"`])|_COLORS\b)/;

    test('the scan recognises the ways a colour can be fixed', () => {
        for (const bad of ["color: '#E0E0E0'", "color: isUser ? 'white' : x", 'color: TIER_COLORS.paid', 'textColor="#fff"']) {
            expect(bad).toMatch(FIXED_TEXT_COLOR);
        }
        for (const ok of ["backgroundColor: '#333'", 'color: theme.colors.onSurface', 'color: string', "color: accentText(theme.dark).amber"]) {
            expect(ok).not.toMatch(FIXED_TEXT_COLOR);
        }
    });

    test('no screen or component hardcodes a text colour', () => {
        expect(tsxFiles.length).toBeGreaterThan(20);
        const offenders = tsxFiles.flatMap(file => read(file).split('\n')
            .map((line, i) => `${file}:${i + 1} ${line.trim()}`)
            .filter(line => FIXED_TEXT_COLOR.test(line)));
        expect(offenders).toEqual([]);
    });

    const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    const over = (top, alpha, base) => top.map((v, i) => v * alpha + base[i] * (1 - alpha));
    const luminance = color => color
        .map(v => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a, b) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };

    // react-native-paper 5 MD3 tokens: surfaceVariant (entity card), primaryContainer
    // (binding-code card) and elevation.level1 (default Card).
    const SURFACES = {
        light: { card: [231, 224, 236], binding: [234, 221, 255], plain: [247, 243, 249] },
        dark: { card: [73, 69, 79], binding: [79, 55, 139], plain: [37, 35, 42] },
    };
    const TINTS = { green: '#4CAF50', amber: '#FFC107', red: '#F44336', grey: '#9E9E9E', blue: '#60A5FA', cyan: '#22D3EE' };

    test.each(['light', 'dark'])('coloured text is at least 4.5:1 in %s theme', scheme => {
        const table = pick(read('ios-app', 'constants', 'colors.ts'), /ACCENT_TEXT = \{[\s\S]*?\n\};/, 'ACCENT_TEXT');
        const row = pick(table, new RegExp(`${scheme}: \\{[^}]*\\}`), `${scheme} accents`);
        const accents = Object.fromEntries([...row.matchAll(/(\w+): '(#[0-9A-F]{6})'/g)].map(m => [m[1], rgb(m[2])]));
        expect(Object.keys(accents).sort()).toEqual(Object.keys(TINTS).sort());

        const { card, binding, plain } = SURFACES[scheme];
        const ratios = Object.entries(accents).map(([name, text]) =>
            [`${name} badge`, contrast(text, over(rgb(TINTS[name]), 0x22 / 255, card))]);
        ratios.push(
            ['level', contrast(accents.amber, card)],
            ['binding warning', contrast(accents.amber, over(rgb('#FFC107'), 0.12, binding))],
            ['paid slots', contrast(accents.amber, plain)],
        );
        expect(ratios.filter(([, ratio]) => ratio < 4.5)).toEqual([]);
    });
});

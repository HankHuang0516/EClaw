/**
 * Regression coverage for the Cross-platform Integration Ecosystem info slide.
 * The marketing slide must only present integrations that are actually
 * supported or wired today, and must not show invented platform counts/SLA.
 */

const fs = require('fs');
const path = require('path');

jest.mock('pg', () => ({ Pool: jest.fn().mockImplementation(() => ({ query: () => new Promise(() => {}) })) }));

const SLIDE = path.resolve(__dirname, '../../public/portal/assets/slides/info-integration.html');
const INDEX_JS = path.resolve(__dirname, '../../index.js');

const UNSUPPORTED_VISIBLE_CLAIMS = [
    'Discord',
    'Slack',
    'Teams',
    'LINE',
    'WhatsApp',
    'GitLab',
    'VS Code',
    'JetBrains',
    'Docker',
    'Kubernetes',
    'AWS',
    'Azure',
    'GCP',
    'Vercel',
    'DigitalOcean',
];

describe('Integration ecosystem slide copy', () => {
    const source = fs.readFileSync(SLIDE, 'utf8');

    test('only lists what works today: bot channels, posting platforms, AI services', () => {
        const { CHANNELS } = require('../../channel-repair-log')({})._internal;
        expect(CHANNELS.map(c => c.label.replace(/ (Channel|Bridge)$/, ''))).toEqual(['OpenClaw', 'Claude Code', 'Hermes', 'Codex']);
        for (const name of ['OpenClaw', 'Claude Code', 'Hermes', 'Codex', 'Blogger', 'DEV.to', 'Telegraph', 'Qiita', 'LinkedIn', 'Reddit', 'Tumblr', 'WeChat', 'MiniMax', 'Anthropic', 'OpenAI', 'Voyage']) {
            expect(source).toContain(name);
        }
        for (const name of UNSUPPORTED_VISIBLE_CLAIMS) {
            expect(source).not.toContain(name);
        }
    });

    test('removes invented scale, success-rate, and SLA stats', () => {
        expect(source).not.toContain('50+');
        expect(source).not.toContain('99.9%');
        expect(source).not.toContain('24/7');
        // The three numbers are the lists above them, counted.
        const lists = [...source.matchAll(/<div class="platform-list">([\s\S]*?)<\/div>/g)].map(m => (m[1].match(/platform-tag/g) || []).length);
        const stats = [...source.matchAll(/<div class="stat-number">(\d+)<\/div>/g)].map(m => +m[1]);
        expect(lists).toEqual([4, 9, 4]);
        expect(stats).toEqual(lists);
    });

    test('does not keep a dead complete-integration-list CTA', () => {
        expect(source).not.toContain('查看完整整合列表');
        expect(source).not.toMatch(/href=["']#["']/);
    });

    test('clearly states that only available or wired capabilities are shown', () => {
        expect(source).toContain('這些現在就能用');
        expect(source).toContain('這裡只列現在就能用的，還在做的等做好才會加進來');
    });
});

describe('info-integration-slide debug endpoint registration', () => {
    test('backend exposes an authenticated temporary debug endpoint for slide verification', () => {
        const source = fs.readFileSync(INDEX_JS, 'utf8');
        expect(source).toMatch(/app\.get\(['"]\/api\/debug\/info-integration-slide['"]/);
        expect(source).toMatch(/unsupportedClaimsPresent/);
        expect(source).toMatch(/supportedIntegrationsPresent/);
        expect(source).toMatch(/hasActualStats/);
        expect(source).toMatch(/hasDeadCompleteListCta/);
    });
});

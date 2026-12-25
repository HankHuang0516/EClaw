'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const kanbanHtml = fs.readFileSync(path.join(ROOT, 'public', 'portal', 'kanban.html'), 'utf8');

describe('kanban automation dispatch mode UX', () => {
    test('create automation form exposes idle_only dispatch mode', () => {
        expect(kanbanHtml).toContain('id="newDispatchMode"');
        expect(kanbanHtml).toContain('<option value="idle_only" data-i18n="kb_dispatch_idle">Idle only</option>');
        expect(kanbanHtml).toMatch(/body\.dispatchMode\s*=\s*document\.getElementById\('newDispatchMode'\)\.value === 'idle_only'/);
    });

    test('edit automation form exposes and persists dispatch mode', () => {
        expect(kanbanHtml).toContain('id="editDispatchMode"');
        expect(kanbanHtml).toContain('setAutoDispatchMode');
        expect(kanbanHtml).toMatch(/cardBody\.dispatchMode\s*=\s*dispatchMode/);
    });

    test('card detail displays dispatch mode state', () => {
        expect(kanbanHtml).toContain("🚦 ${t('kb_dispatch_mode', 'Dispatch Mode')}: ${dispatchLabel(card.dispatchMode)}");
    });

    test('schedule tab exposes dispatch mode control', () => {
        expect(kanbanHtml).toContain('id="sp-dispatch-mode"');
        expect(kanbanHtml).toMatch(/assignedBots, dispatchMode/);
    });

    test('automation list and timeline surface dispatch mode without opening edit form', () => {
        expect(kanbanHtml).toContain('🚦 ${dispatchLabel(c.dispatchMode)}');
        expect(kanbanHtml).toContain('🚦 ${dispatchLabel(dispatchMode)}');
    });
});

const m = require('../../aihankapps-hub/hub-ux293.js');
describe('hub ux293 link helpers', () => {
  test('types', () => {
    expect(m.linkType('https://github.com/a/b/pull/3')).toBe('PR');
    expect(m.linkType('https://x.test/a.pdf')).toBe('PDF');
    expect(m.linkType('https://x.test/a.mp4')).toBe('影片');
  });
  test('shorten keeps bound', () => { expect(m.shorten('x'.repeat(80)).length).toBe(48); });
  test('broken', () => {
    expect(m.brokenReason({ getAttribute: () => '#', dataset: {} })).toBeTruthy();
    expect(m.brokenReason({ getAttribute: () => '/ok', dataset: {}, href: 'https://x.test/ok' })).toBe('');
  });
});
describe('hub ux293 muse-8 return fixes', () => {
  test('background writes never toast, user writes do', () => {
    expect(m.isUserWrite('POST', '/api/aihankapps/hub/tasks/1/note', false, 100)).toBe(true);
    expect(m.isUserWrite('POST', '/api/aihankapps/hub/tasks/1/note', false, 60000)).toBe(false);
    expect(m.isUserWrite('POST', '/api/aihankapps/hub/alerts/read', false, 100)).toBe(false);
    expect(m.isUserWrite('PUT', '/api/aihankapps/hub/presence', false, 100)).toBe(false);
    expect(m.isUserWrite('POST', '/api/x', true, 100)).toBe(false);
    expect(m.isUserWrite('GET', '/api/x', false, 100)).toBe(false);
  });
  test('safeHref blocks javascript:', () => {
    expect(m.safeHref('javascript:alert(1)')).toBe('#');
    expect(m.safeHref('https://x.test/a')).toBe('https://x.test/a');
    expect(m.safeHref('#tasks')).toBe('#tasks');
  });
  const tasks = [
    { id: 293, title: 'UX fix', status: 'blocked', waitingFor: 'muse-7', lastEventAt: 200, prUrls: ['https://github.com/a/b/pull/1'] },
    { id: 1, title: 'other', status: 'awaiting_acceptance', waitingFor: 'hank', lastEventAt: 50 }
  ];
  test('inbox counts from real task list', () => {
    expect(m.inboxCounts(tasks, 'muse-7', 100)).toEqual({ unread: 1, hank: 1, acceptance: 1, blocked: 1 });
  });
  test('search covers id, title and PR links', () => {
    expect(m.searchTasks(tasks, '293')).toHaveLength(1);
    expect(m.searchTasks(tasks, 'pull/1')).toHaveLength(1);
    expect(m.searchTasks(tasks, '<b>zzz</b>')).toHaveLength(0);
  });
});
describe('hub ux293 draft wiring (#293 item 9)', () => {
  test('commander/task fields use canonical HubDrafts keys', () => {
    expect(m.draftKeyFor('commander-chat-input')).toBe('commander-chat');
    expect(m.draftKeyFor('commander-chat-edit-7')).toBe('commander-chat-edit-7');
    expect(m.draftKeyFor('task-note-293')).toBe('task-note-293');
    expect(m.draftKeyFor('task-create-title')).toBe('task-create-title');
    expect(m.draftKeyFor('task-reason-293-blocked')).toBe('task-reason-293-blocked');
  });
});
describe('hub ux293 item 6 cross-device merge', () => {
  test('union by href, local first, capped', () => {
    const local = [{ href: '#a', title: 'A' }, { href: '#b', title: 'B' }];
    const remote = [{ href: '#b', title: 'B2' }, { href: '#c', title: 'C' }];
    expect(m.mergeItems(local, remote)).toEqual([
      { href: '#a', title: 'A' }, { href: '#b', title: 'B' }, { href: '#c', title: 'C' }]);
    expect(m.mergeItems(null, null)).toEqual([]);
    expect(m.mergeItems(Array.from({ length: 40 }, (_, i) => ({ href: '#' + i })), [])).toHaveLength(30);
  });
});
describe('12/25: the task list leaves out the long text of finished cards', () => {
  const src = require('fs').readFileSync(require.resolve('../../aihankapps-hub/hub-ux293.js'), 'utf8');
  test('search reads that text, so it loads whole cards; badges and filters use the plain list', () => {
    expect(m.searchTasks([{ id: 9, title: 'x', requirements: '只在需求裡的字', status: 'accepted' }], '需求裡')).toHaveLength(1);
    expect(src.match(/loadTasks\(true\)/g)).toHaveLength(1);
    expect(src).toMatch(/function search\(\)[\s\S]{0,250}loadTasks\(true\)/);
    expect(src).toContain("(full ? '?full=1' : '')");
  });
});

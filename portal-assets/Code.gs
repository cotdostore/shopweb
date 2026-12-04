// Configure ONLY in Project Settings > Script properties; never paste secrets in source.
// PORTAL_SYNC_URL   https://<your-worker>/portal/api/sync
// PORTAL_SYNC_TOKEN token generated on the portal admin page
// Document IDs are discovered automatically from active accounts on the portal.
function installSync() {
  portalConfig_();
  // Confirm an initial sync succeeds before replacing the trigger.
  syncPortal();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'syncPortal')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncPortal').timeBased().everyMinutes(5).create();
}
function portalConfig_() {
  const properties = PropertiesService.getScriptProperties();
  const url = properties.getProperty('PORTAL_SYNC_URL');
  const token = properties.getProperty('PORTAL_SYNC_TOKEN');
  if (!/^https:\/\/[^/]+\/portal\/api\/sync$/.test(url || '') || !token)
    throw new Error('Set PORTAL_SYNC_URL and PORTAL_SYNC_TOKEN in Script properties.');
  return {url: url, token: token};
}
// Rank tabs by account content and title; ties keep document order.
function portalSourceContent_(doc, tabId) {
  if (tabId) {
    let selected;
    function find(items) {
      (items || []).forEach(function(tab) {
        if ((tab.tabProperties || {}).tabId === tabId)
          selected = (((tab.documentTab || {}).body || {}).content || []);
        find(tab.childTabs);
      });
    }
    find(doc.tabs);
    if (!selected) throw new Error('Configured Docs tab was not found.');
    return selected;
  }
  if (!doc.tabs || !doc.tabs.length) return (doc.body || {}).content;
  let best, bestScore = -Infinity;
  function hasAccount(items) {
    return (items || []).some(function(item) {
      const text = ((item.paragraph || {}).elements || []).map(e => (e.textRun || {}).content || '').join('');
      // Netflix fields can share a paragraph separated by soft line breaks.
      return text.split(/\r\n|[\n\r\v\u2028\u2029]/).some(line => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
        line.trim().replace(/^(?:tk|tài khoản|tai khoan|email)\s*:\s*/i, ''))) || ((item.table || {}).tableRows || [])
        .some(row => (row.tableCells || []).some(cell => hasAccount(cell.content)));
    });
  }
  function visit(items, archivedParent) {
    (items || []).forEach(function(tab) {
      const title = String((tab.tabProperties || {}).title || '').normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const archived = archivedParent || /\b(het han|expired|archive|archived|backup|old|cu|du phong|khong dung|inactive)\b/.test(title);
      const primary = /\b(acc chinh|tai khoan chinh|main|primary)\b/.test(title);
      const active = /\b(dang dung|dang hoat dong|active|current|moi)\b/.test(title);
      const content = (((tab.documentTab || {}).body || {}).content || []);
      const score = (hasAccount(content) ? 1000 : 0) + (archived ? -200 : primary ? 40 : active ? 30 : 0);
      if (score > bestScore) { bestScore = score; best = content; }
      visit(tab.childTabs, archived);
    });
  }
  visit(doc.tabs, false);
  return best;
}
function syncPortal() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const config = portalConfig_();
    // Refresh every run: newly added Docs need no Script property changes.
    const sources = UrlFetchApp.fetch(config.url, {
      method: 'get', headers: {Authorization: 'Bearer ' + config.token},
      muteHttpExceptions: true, followRedirects: false
    });
    if (sources.getResponseCode() !== 200)
      throw new Error('Cannot load portal documents, status ' + sources.getResponseCode());
    const ids = JSON.parse(sources.getContentText()).sourceIds;
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{10,200}(?:\?tab=[a-zA-Z0-9._-]{1,200})?$/.test(id)))
      throw new Error('Invalid portal document list.');
    let failures = 0;
    const documents = new Map();
    ids.forEach(function(sourceId, index) {
      let stage = 'read_document', status = null;
      try {
        const observedAt = Date.now();
        const parts = sourceId.split('?tab='), id = parts[0], tabId = parts[1];
        // Advanced Docs service accepts documents.readonly; DocumentApp.openById
        // would require the broader documents write scope.
        // Read a shared document once per run; each connection selects its own tab.
        if (!documents.has(id)) {
          try { documents.set(id, {doc: Docs.Documents.get(id, {includeTabsContent: true})}); }
          catch (error) { documents.set(id, {error: error}); }
        }
        const loaded = documents.get(id);
        if (loaded.error) throw loaded.error;
        const doc = loaded.doc;
        const paragraphs = [];
        function walkContent(items) {
          (items || []).forEach(function(item) {
            if (item.paragraph) {
              const runs = (item.paragraph.elements || []).map(e => e.textRun).filter(Boolean);
              paragraphs.push({
                text: runs.map(r => r.content || '').join(''),
                links: runs.filter(r => r.textStyle && r.textStyle.link && r.textStyle.link.url)
                  .map(r => ({url: r.textStyle.link.url}))
              });
            }
            ((item.table || {}).tableRows || []).forEach(function(row) {
              (row.tableCells || []).forEach(cell => walkContent(cell.content));
            });
          });
        }
        // Preserve labeled Netflix fields (Access key, Profile, PIN, 2FA) verbatim.
        // The portal selects its parser using the account's service, not document text.
        stage = 'select_tab';
        walkContent(portalSourceContent_(doc, tabId));
        stage = 'portal_sync';
        const response = UrlFetchApp.fetch(config.url, {
          method: 'post', contentType: 'application/json',
          headers: {Authorization: 'Bearer ' + config.token},
          payload: JSON.stringify({sourceId: sourceId, observedAt: observedAt, paragraphs: paragraphs}),
          muteHttpExceptions: true, followRedirects: false
        });
        status = response.getResponseCode();
        if (status !== 200) throw new Error('Portal rejected sync, status ' + status);
      } catch (error) {
        failures++;
        // Identify the configured source without logging credentials or 2FA links.
        console.error('Portal document sync failed: ' + JSON.stringify({index: index, sourceId: sourceId, stage: stage, status: status}));
      }
    });
    if (failures) throw new Error(failures + ' document(s) could not sync. Check access and portal account status.');
  } finally {lock.releaseLock();}
}
function stopSync() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'syncPortal')
    .forEach(t => ScriptApp.deleteTrigger(t));
}

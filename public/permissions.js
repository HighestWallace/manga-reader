// Reopen only previously authorized directories. Browsers require a user gesture
// for a new permission prompt, so startup must never call requestPermission().
export async function restoreAuthorizedSources({ sources, handles, isConnected, load, onStatus = () => {} }) {
  const result = { restored: [], pending: [], failed: [] };
  for (const source of sources) {
    if (source.demo || isConnected(source.id)) continue;
    const handle = handles.get(source.id);
    if (!handle || typeof handle.queryPermission !== 'function') {
      onStatus(source.id, 'reselect'); result.pending.push(source.id); continue;
    }
    onStatus(source.id, 'checking');
    try {
      const permission = await handle.queryPermission({ mode: 'read' });
      if (permission !== 'granted') {
        onStatus(source.id, permission === 'denied' ? 'denied' : 'prompt');
        result.pending.push(source.id); continue;
      }
      onStatus(source.id, 'loading');
      if (await load(source, handle)) {
        onStatus(source.id, 'ready'); result.restored.push(source.id);
      } else {
        onStatus(source.id, 'unavailable'); result.failed.push(source.id);
      }
    } catch {
      onStatus(source.id, 'unavailable'); result.failed.push(source.id);
    }
  }
  return result;
}

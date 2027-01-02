// 메모리 저장소 (STORAGE_MODE=memory). 인터페이스: get, put, findByJoinCode, list, flush, close (TRD §8)
export function createMemoryStore() {
  const sessions = new Map();
  return {
    kind: 'memory',
    get(sessionId) {
      return sessions.get(sessionId) || null;
    },
    put(session) {
      sessions.set(session.sessionId, session);
    },
    findByJoinCode(code) {
      for (const s of sessions.values()) {
        if (s.joinCode === code && s.state !== 'ENDED') return s;
      }
      return null;
    },
    list() {
      return [...sessions.values()];
    },
    delete(sessionId) {
      sessions.delete(sessionId);
    },
    async flush() {},
    async close() {},
  };
}

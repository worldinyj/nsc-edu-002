// 저장소 선택 (TRD §8 인터페이스: get(sessionId), put(session), findByJoinCode(code), list())
import { createMemoryStore } from './memory.js';
import { createFileStore } from './file.js';
import { applyAnswerRecord } from '../engine/session.js';

export { createMemoryStore, createFileStore };

export function createStore(config) {
  if (config.storageMode === 'file') return createFileStore({ dataFile: config.dataFile, applyRecord: applyAnswerRecord, logger: config.logger || console });
  return createMemoryStore();
}

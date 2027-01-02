// 파일 저장소 (STORAGE_MODE=file). 메모리 사본 + DATA_FILE JSON 스냅샷 + 답변 저널.
// - 시작 시 DATA_FILE을 읽어 복원(없으면 빈 상태, 손상 시 .corrupt-<ts>로 옮기고 빈 상태),
//   이어서 저널(DATA_FILE.journal-N)의 답변 기록 중 스냅샷 이후 것을 다시 적용한다.
// - put()은 debounceMs 안에 모아서(최대 maxWaitMs 지연), put(s,{durable:true})는 즉시 스냅샷 기록.
//   기록은 동기식 임시 파일 + fsync + rename(원자적) — 비동기 기록 간 순서 역전이 없도록 동기로 한다.
// - 답변은 수락 응답 전에 저널에 한 줄씩 동기 기록(write) → 프로세스 강제 종료(kill -9)에도 수락된 답변 유지.
//   (fsync는 스냅샷에서만 하므로 정전 수준의 장애에는 마지막 스냅샷 이후 답변이 유실될 수 있다.)
// - 참가·동의·라운드 제어·종료 등 구조 변경은 durable 기록으로 즉시 반영된다.
// - 스냅샷에는 라운드 덱(정답 포함)이 서버 전용으로 저장된다 → 파일 권한 0600, data/는 git 제외.
import fs from 'node:fs';
import path from 'node:path';
import { createMemoryStore } from './memory.js';

export const SNAPSHOT_FORMAT = 'nsc-edu-002/sessions@1';

export function createFileStore({ dataFile, debounceMs = 50, maxWaitMs = 250, applyRecord = null, logger = console } = {}) {
  const mem = createMemoryStore();
  const dir = path.dirname(dataFile);
  const base = path.basename(dataFile);
  let timer = null;
  let firstDirtyAt = 0;
  let closed = false;
  let seq = 0; // 마지막 저널 기록 번호
  let journalNo = 0;
  let journalFd = null;

  const journalPath = (n) => path.join(dir, `${base}.journal-${n}`);
  const listJournals = () => {
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => f.startsWith(base + '.journal-'))
        .map((f) => Number(f.slice(base.length + '.journal-'.length)))
        .filter((n) => Number.isInteger(n))
        .sort((a, b) => a - b);
    } catch {
      return [];
    }
  };

  // ---- 동기 로드 ----
  let snapSeq = 0;
  try {
    const raw = fs.readFileSync(dataFile, 'utf8');
    const snap = JSON.parse(raw);
    if (!snap || snap.format !== SNAPSHOT_FORMAT || !Array.isArray(snap.sessions)) throw new Error('format');
    for (const s of snap.sessions) mem.put(s);
    snapSeq = Number(snap.journalSeq) || 0;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      const moved = `${dataFile}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(dataFile, moved);
      } catch {}
      logger.error?.(`[store] 스냅샷을 읽지 못해 빈 상태로 시작합니다 (${err.message}); 원본은 ${path.basename(moved)}`);
    }
  }
  seq = snapSeq;
  let replayed = 0;
  const journals = listJournals();
  for (const n of journals) {
    let text = '';
    try {
      text = fs.readFileSync(journalPath(n), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // 마지막 줄이 잘린 경우
      }
      if (!(rec.seq > snapSeq)) continue;
      seq = Math.max(seq, rec.seq);
      const s = mem.get(rec.sessionId);
      if (s && applyRecord) {
        try {
          if (applyRecord(s, rec)) replayed++;
        } catch (e) {
          logger.error?.(`[store] 저널 적용 실패: ${e.message}`);
        }
      }
    }
  }
  journalNo = journals.length ? journals.at(-1) + 1 : 1;

  function openJournal() {
    fs.mkdirSync(dir, { recursive: true });
    journalFd = fs.openSync(journalPath(journalNo), 'a', 0o600);
  }

  function serialize() {
    return JSON.stringify({ format: SNAPSHOT_FORMAT, savedAt: Date.now(), journalSeq: seq, sessions: mem.list() });
  }

  /** 스냅샷 직전 저널 교체: 이후 기록은 새 저널로. 반환: 스냅샷 성공 시 지워도 되는 저널 번호 상한. */
  function rotate() {
    const upto = journalNo;
    if (journalFd !== null) {
      fs.closeSync(journalFd);
      journalFd = null;
    }
    journalNo += 1;
    return upto;
  }

  function removeJournalsUpTo(n) {
    for (const j of listJournals()) if (j <= n) fs.rmSync(journalPath(j), { force: true });
  }

  function writeSync() {
    fs.mkdirSync(dir, { recursive: true });
    const data = serialize();
    const upto = rotate();
    const tmp = `${dataFile}.tmp-${process.pid}`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, dataFile);
    removeJournalsUpTo(upto);
  }

  function runWrite() {
    timer = null;
    firstDirtyAt = 0;
    try {
      writeSync();
    } catch (err) {
      logger.error?.(`[store] 기록 실패: ${err.message}`);
    }
  }

  function schedule() {
    if (closed) return;
    const now = Date.now();
    if (!firstDirtyAt) firstDirtyAt = now;
    if (timer) clearTimeout(timer);
    const wait = Math.max(0, Math.min(debounceMs, firstDirtyAt + maxWaitMs - now));
    timer = setTimeout(runWrite, wait);
  }

  return {
    kind: 'file',
    dataFile,
    replayedOnLoad: replayed,
    get: mem.get,
    findByJoinCode: mem.findByJoinCode,
    list: mem.list,
    /** durable:true면 즉시 동기 기록(참가·라운드 제어·종료 등 드문 구조 변경), 아니면 모아서 기록. */
    put(session, opts) {
      mem.put(session);
      if (opts && opts.durable && !closed) {
        if (timer) clearTimeout(timer);
        runWrite();
      } else schedule();
    },
    delete(sessionId) {
      mem.delete(sessionId);
      schedule();
    },
    /** 답변 기록을 저널에 동기 기록(수락 응답 전에 호출). */
    append(rec) {
      if (closed) return;
      if (journalFd === null) openJournal();
      seq += 1;
      fs.writeSync(journalFd, JSON.stringify({ ...rec, seq }) + '\n');
    },
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        firstDirtyAt = 0;
      }
      writeSync();
    },
    async close() {
      if (closed) return;
      await this.flush();
      closed = true;
      if (journalFd !== null) {
        fs.closeSync(journalFd);
        journalFd = null;
      }
    },
  };
}

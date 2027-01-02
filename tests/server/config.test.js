// 설정: 토큰 서명 키 출처(TOKEN_SECRET > file 저장소의 자동 키 > 임시 키)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../../server/config.js';

test('TOKEN_SECRET이 없으면 file 저장소는 데이터 파일 옆 키를 만들어 재시작에도 같은 키를 쓴다(0600)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb60-cfg-'));
  const env = { STORAGE_MODE: 'file', DATA_FILE: path.join(dir, 'state.json') };
  const a = loadConfig(env);
  const b = loadConfig(env);
  assert.equal(a.tokenSecretSource, 'file');
  assert.equal(a.tokenSecret, b.tokenSecret);
  assert.ok(a.tokenSecret.length >= 32);
  const st = fs.statSync(path.join(dir, 'state.json.token-secret'));
  assert.equal(st.mode & 0o777, 0o600);
});

test('TOKEN_SECRET이 있으면 그것을 쓰고 파일을 만들지 않음, memory 저장소는 매번 새 임시 키', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb60-cfg-'));
  const c = loadConfig({ STORAGE_MODE: 'file', DATA_FILE: path.join(dir, 's.json'), TOKEN_SECRET: 'x'.repeat(40) });
  assert.equal(c.tokenSecretSource, 'env');
  assert.equal(fs.existsSync(path.join(dir, 's.json.token-secret')), false);
  const m1 = loadConfig({});
  const m2 = loadConfig({});
  assert.equal(m1.tokenSecretSource, 'ephemeral');
  assert.notEqual(m1.tokenSecret, m2.tokenSecret);
});

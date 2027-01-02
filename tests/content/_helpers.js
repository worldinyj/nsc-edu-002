// 테스트 공용 도우미 (node --test가 직접 실행하지 않는 파일명)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../server/content/loader.js';

export const SYN_DIR = path.join(REPO_ROOT, 'content', 'synthetic');
export const PRIV_DIR = path.join(REPO_ROOT, 'content', 'private');
export const SCHEMA_DIR = path.join(REPO_ROOT, 'content', 'schema');

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const synFramework = () => readJson(path.join(SYN_DIR, 'framework.json'));
export const synRoles = () => readJson(path.join(SYN_DIR, 'role_questions.json'));
export const schema = (name) => readJson(path.join(SCHEMA_DIR, name));

/**
 * 이 저장소 스키마가 쓰는 키워드만 지원하는 최소 JSON Schema(2020-12) 평가기.
 * 지원: $ref(#/$defs/..), type, const, enum, required, properties, additionalProperties(false|schema),
 *       items(false|schema), prefixItems, minItems, maxItems, uniqueItems, minLength, pattern, anyOf, allOf, if/then.
 * format·description 등 주석성 키워드는 무시한다.
 */
export function schemaErrors(rootSchema, data) {
  const errors = [];
  const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  const resolve = (ref) => ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], rootSchema);
  function check(s, v, p, errs) {
    if (s === true) return;
    if (s === false) return errs.push(`${p}: 허용되지 않음`);
    if (s.$ref) check(resolve(s.$ref), v, p, errs);
    if (s.type) {
      const t = typeOf(v);
      const ok = s.type === t || (s.type === 'number' && (t === 'integer' || t === 'number'));
      if (!ok) return errs.push(`${p}: type ${s.type} 기대, ${t}`);
    }
    if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(v)) errs.push(`${p}: const 불일치`);
    if (s.enum && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) errs.push(`${p}: enum 불일치`);
    if (typeof v === 'string') {
      if (s.minLength !== undefined && v.length < s.minLength) errs.push(`${p}: minLength`);
      if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) errs.push(`${p}: pattern`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${p}: minItems`);
      if (s.maxItems !== undefined && v.length > s.maxItems) errs.push(`${p}: maxItems`);
      if (s.uniqueItems && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) errs.push(`${p}: uniqueItems`);
      const pre = s.prefixItems ?? [];
      v.forEach((x, i) => {
        if (i < pre.length) check(pre[i], x, `${p}[${i}]`, errs);
        else if (s.items !== undefined) check(s.items, x, `${p}[${i}]`, errs);
      });
    }
    if (typeOf(v) === 'object') {
      for (const r of s.required ?? []) if (!(r in v)) errs.push(`${p}: required ${r}`);
      for (const [k, x] of Object.entries(v)) {
        if (s.properties && k in s.properties) check(s.properties[k], x, `${p}.${k}`, errs);
        else if (s.additionalProperties !== undefined && s.properties) check(s.additionalProperties, x, `${p}.${k}`, errs);
      }
    }
    if (s.anyOf && !s.anyOf.some((sub) => { const e = []; check(sub, v, p, e); return e.length === 0; })) errs.push(`${p}: anyOf 불일치`);
    for (const sub of s.allOf ?? []) check(sub, v, p, errs);
    if (s.if) {
      const e = [];
      check(s.if, v, p, e);
      if (e.length === 0 && s.then) check(s.then, v, p, errs);
    }
  }
  check(rootSchema, data, '$', errors);
  return errors;
}

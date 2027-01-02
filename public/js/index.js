// Landing page: join code, teacher, solo practice.
import { health } from './api.js';
import { setDemoBanner, normalizeCode, CODE_RE } from './ui.js';

const form = document.getElementById('join-form');
const input = document.getElementById('join-code');
const error = document.getElementById('join-error');

input.addEventListener('input', () => {
  const v = normalizeCode(input.value);
  if (v !== input.value) input.value = v;
  error.hidden = true;
  input.removeAttribute('aria-invalid');
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = normalizeCode(input.value);
  if (!CODE_RE.test(code)) {
    error.textContent = code.length !== 6 ? '코드 6자리를 모두 넣어 주세요.' : '코드에 쓰지 않는 글자가 있어요. 0·O·1·I는 쓰지 않아요.';
    error.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  location.href = `/play.html?c=${encodeURIComponent(code)}`;
});

health().then((h) => setDemoBanner(h && h.contentLabel));

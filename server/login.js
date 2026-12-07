const form = document.getElementById('accessForm');
const error = document.getElementById('accessError');
const button = document.getElementById('accessButton');
const input = document.getElementById('accessKey');
const toggleKey = document.getElementById('toggleKey');

toggleKey?.addEventListener('click', () => {
  if (!input) return;
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  toggleKey.textContent = showing ? '显示' : '隐藏';
  toggleKey.setAttribute('aria-label', showing ? '显示访问密钥' : '隐藏访问密钥');
  toggleKey.setAttribute('aria-pressed', String(!showing));
});

async function authenticate(key) {
  button.disabled = true;
  button.textContent = '正在验证…';
  error.textContent = '';
  try {
    const response = await fetch('/api/auth', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }),
    });
    if (!response.ok) throw new Error((await response.json()).error || '登录失败');
    location.replace('/');
  } catch (cause) {
    error.textContent = cause.message;
    button.disabled = false;
    button.textContent = '进入书库';
  }
}

form?.addEventListener('submit', event => {
  event.preventDefault();
  authenticate(document.getElementById('accessKey').value.trim());
});

const key = new URLSearchParams(location.hash.slice(1)).get('access');
if (key) {
  // The fragment is never sent in HTTP requests. Clear it before doing anything
  // else so it is not left in the address bar or referrer/navigation history.
  history.replaceState(null, '', location.pathname + location.search);
  if (form) authenticate(key);
}

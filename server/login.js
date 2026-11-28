const form = document.getElementById('accessForm');
const error = document.getElementById('accessError');
const button = document.getElementById('accessButton');

async function authenticate(key) {
  button.disabled = true; error.textContent = '';
  try {
    const response = await fetch('/api/auth', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }),
    });
    if (!response.ok) throw new Error((await response.json()).error || '登录失败');
    location.replace('/');
  } catch (cause) { error.textContent = cause.message; button.disabled = false; }
}
form?.addEventListener('submit', event => {
  event.preventDefault(); authenticate(document.getElementById('accessKey').value.trim());
});
const key = new URLSearchParams(location.hash.slice(1)).get('access');
if (key) {
  // The fragment is never sent in HTTP requests. Clear it before doing anything
  // else so it is not left in the address bar or referrer/navigation history.
  history.replaceState(null, '', location.pathname + location.search);
  if (form) authenticate(key);
}

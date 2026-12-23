const label = document.getElementById('state');
const button = document.getElementById('sync');

function show(s) {
  button.disabled = !!s?.running;
  if (!s) label.textContent = 'Ainda não sincronizado.';
  else if (s.running) label.textContent = `Lendo os salvos: ${s.read}`;
  else if (!s.ok) label.textContent = s.error;
  else label.textContent = `${s.added} novos em ${new Date(s.at).toLocaleString('pt-BR')}. Para trazer os nomes das coleções, abra Perfil > Salvos no Instagram.`;
}
chrome.storage.local.get('state').then(({ state }) => show(state));
chrome.storage.onChanged.addListener((c) => { if (c.state) show(c.state.newValue); });
button.addEventListener('click', () => { show({ running: true, read: 0 }); chrome.runtime.sendMessage({ type: 'sync' }).then(show); });

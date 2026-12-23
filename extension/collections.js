// O Instagram só mostra os nomes das coleções na página Perfil > Salvos; ao visitá-la, eles são lidos daqui.
let timer = null;
function read() {
  timer = null;
  if (!location.pathname.includes('/saved')) return;
  const names = {};
  for (const a of document.querySelectorAll('a[href*="/saved/"]')) {
    const id = a.getAttribute('href').match(/\/saved\/[^/]+\/(\d+)\/?$/)?.[1];
    const name = a.innerText.trim();
    if (id && name) names[id] = name;
  }
  if (Object.keys(names).length) chrome.runtime.sendMessage({ type: 'collections', names }).catch(() => {});
}
new MutationObserver(() => { timer ??= setTimeout(read, 1500); }).observe(document.body, { childList: true, subtree: true });
read();

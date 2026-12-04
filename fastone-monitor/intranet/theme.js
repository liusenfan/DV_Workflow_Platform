// Runs before either page stylesheet, including after the session loader replaces the document.
(() => {
  const key = 'bach-dv-workbench-theme';
  const root = document.documentElement;
  let theme = 'dark';
  try {
    if (localStorage.getItem(key) === 'light') theme = 'light';
  } catch {}
  root.dataset.theme = theme;
  if (document.currentScript.hasAttribute('data-entry')) return;

  function apply(light) {
    root.dataset.theme = light ? 'light' : 'dark';
    const button = document.getElementById('theme-toggle');
    if (button) {
      button.setAttribute('aria-checked', String(light));
      button.title = light ? '切换到暗色模式' : '切换到亮色模式';
    }
  }
  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('theme-toggle');
    if (!button) return;
    apply(root.dataset.theme === 'light');
    button.addEventListener('click', () => {
      apply(root.dataset.theme !== 'light');
      try { localStorage.setItem(key, root.dataset.theme); } catch {}
    });
  }, {once:true});
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(event.newValue === 'light');
  });
})();

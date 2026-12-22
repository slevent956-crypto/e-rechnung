// Vor dem ersten Zeichnen ausführen, damit nichts aufblitzt.
(() => {
  const sys = matchMedia('(prefers-color-scheme: dark)');
  let saved = null; try { saved = localStorage.getItem('theme'); } catch {}
  const apply = () => {
    const t = saved || (sys.matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = t;
    document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#000000' : '#f5f5f7';
  };
  apply(); sys.addEventListener('change', apply);
  window.toggleTheme = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    saved = next === (sys.matches ? 'dark' : 'light') ? null : next; // wieder dem System folgen
    try { saved ? localStorage.setItem('theme', saved) : localStorage.removeItem('theme'); } catch {}
    apply();
  };
})();

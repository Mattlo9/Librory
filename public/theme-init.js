(() => {
  let isDark = true;
  try {
    const raw = window.localStorage.getItem('librory-ui-v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      const theme = parsed && parsed.state ? parsed.state.theme : undefined;
      if (theme === 'light') {
        isDark = false;
      } else if (theme === 'dark') {
        isDark = true;
      } else if (theme === 'system') {
        isDark =
          typeof window.matchMedia === 'function'
            ? window.matchMedia('(prefers-color-scheme: dark)').matches
            : true;
      }
    }
  } catch {
    isDark = true;
  }

  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
})();

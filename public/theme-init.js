(() => {
  function readStoredThemePreference(storageKey) {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return undefined;
      const parsed = JSON.parse(raw);
      const candidate = parsed && parsed.state ? parsed.state.theme : undefined;
      return candidate === 'light' || candidate === 'dark' || candidate === 'system'
        ? candidate
        : undefined;
    } catch {
      return undefined;
    }
  }

  let isDark = true;
  try {
    const theme =
      readStoredThemePreference('librory-prefs-v1') ?? readStoredThemePreference('librory-ui-v1');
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
  } catch {
    isDark = true;
  }

  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
})();

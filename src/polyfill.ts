if (typeof window !== 'undefined' && window.matchMedia) {
  const _orig = window.matchMedia.bind(window);
  window.matchMedia = (query: string): MediaQueryList => {
    const mql = _orig(query);
    if (!mql.addListener) {
      mql.addListener = (cb) => cb && mql.addEventListener('change', cb);
      mql.removeListener = (cb) => cb && mql.removeEventListener('change', cb);
    }
    return mql;
  };
}

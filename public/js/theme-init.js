(function () {
  'use strict';

  var preference = 'system';
  try {
    var saved = window.localStorage.getItem('cspc-orbit:theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') preference = saved;
  } catch (error) {
    console.warn('[theme] Could not read the saved theme preference:', error);
  }

  var systemDark = false;
  try {
    systemDark = Boolean(
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    );
  } catch (error) {
    console.warn('[theme] Could not detect the system color preference:', error);
  }

  var theme = preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
  var root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-theme-preference', preference);

  var themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = theme === 'dark' ? '#09090b' : '#ffffff';
})();

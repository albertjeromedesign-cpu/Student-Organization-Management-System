(function () {
  'use strict';

  var storageKey = 'cspc-orbit:theme';
  var root = document.documentElement;
  var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-theme-choice]'));
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var preference = root.getAttribute('data-theme-preference');
  if (preference !== 'light' && preference !== 'dark' && preference !== 'system') {
    preference = 'system';
  }

  function applyTheme() {
    var theme = preference === 'system'
      ? (media && media.matches ? 'dark' : 'light')
      : preference;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-theme-preference', preference);

    var themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = theme === 'dark' ? '#09090b' : '#ffffff';

    buttons.forEach(function (button) {
      var selected = button.getAttribute('data-theme-choice') === preference;
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  buttons.forEach(function (button) {
    button.addEventListener('click', function () {
      var nextPreference = button.getAttribute('data-theme-choice');
      if (nextPreference !== 'light' && nextPreference !== 'dark' && nextPreference !== 'system') return;

      preference = nextPreference;
      applyTheme();
      try {
        window.localStorage.setItem(storageKey, preference);
      } catch (error) {
        console.warn('[theme] Could not save the theme preference:', error);
      }
    });
  });

  if (media) {
    var handleSystemChange = function () {
      if (preference === 'system') applyTheme();
    };
    if (media.addEventListener) {
      media.addEventListener('change', handleSystemChange);
    } else if (media.addListener) {
      media.addListener(handleSystemChange);
    }
  }

  window.addEventListener('storage', function (event) {
    if (event.key !== storageKey && event.key !== null) return;
    preference = event.key === null ? 'system' : event.newValue;
    if (preference !== 'light' && preference !== 'dark' && preference !== 'system') preference = 'system';
    applyTheme();
  });

  applyTheme();
})();

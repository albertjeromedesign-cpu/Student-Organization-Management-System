(function () {
  'use strict';

  window.OrbitAlertIcons = {
    ensure: function (element, severity) {
      if (!element || element.querySelector('[data-alert-icon]')) return;
      var template = document.querySelector('[data-alert-icon-template="' + severity + '"]');
      if (!template || !template.content.firstElementChild) {
        console.error('[alerts] The ' + severity + ' alert icon template is missing.');
        return;
      }
      element.insertBefore(template.content.firstElementChild.cloneNode(true), element.firstChild);
    },
  };
})();

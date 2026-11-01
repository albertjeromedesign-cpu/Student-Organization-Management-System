(function (root) {
  'use strict';

  var reducedQuery = root.matchMedia
    ? root.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  function mount(container) {
    if (!container) return function () {};
    var svg = container.querySelector('.hero-orbital__svg');
    if (!svg) return function () {};

    var reduced = reducedQuery.matches;
    var nodes = Array.prototype.slice.call(svg.querySelectorAll('.hero-orbital__node'));
    if (!nodes.length) return function () {};

    var cx = 380;
    var cy = 240;

    var configs = nodes.map(function (node, index) {
      return {
        element: node,
        radiusX: 175 + index * 55,
        radiusY: 88 + index * 35,
        angle: (index / nodes.length) * Math.PI * 2,
        speed: 0.09 + index * 0.04,
        paused: false
      };
    });

    var raf = null;
    var start = null;
    var active = true;

    function animate(timestamp) {
      if (!active) return;
      if (!start) start = timestamp;
      var elapsed = (timestamp - start) / 1000;

      if (!reduced) {
        configs.forEach(function (config) {
          if (config.paused) return;
          var angle = config.angle + elapsed * config.speed;
          config.element.setAttribute('cx', String(cx + Math.cos(angle) * config.radiusX));
          config.element.setAttribute('cy', String(cy + Math.sin(angle) * config.radiusY));
        });
      }

      raf = root.requestAnimationFrame(animate);
    }

    function pause() {
      active = false;
      if (raf) {
        root.cancelAnimationFrame(raf);
        raf = null;
      }
    }

    function resume() {
      if (active) return;
      active = true;
      start = null;
      raf = root.requestAnimationFrame(animate);
    }

    var visibilityHandler = function () {
      if (root.document.hidden) pause();
      else resume();
    };

    if (typeof root.addEventListener === 'function') {
      root.addEventListener('visibilitychange', visibilityHandler, { passive: true });
    }

    if (!reduced) {
      raf = root.requestAnimationFrame(animate);
    }

    return function unmount() {
      pause();
      root.removeEventListener('visibilitychange', visibilityHandler);
    };
  }

  var containers = root.document.querySelectorAll('[data-hero-orbital]');
  var instances = Array.prototype.slice.call(containers).map(mount);

  root.addEventListener('beforeunload', function () {
    instances.forEach(function (unmount) { if (unmount) unmount(); });
  });
})(typeof window !== 'undefined' ? window : globalThis);

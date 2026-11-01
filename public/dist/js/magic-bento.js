(function () {
  'use strict';

  var cards = Array.prototype.slice.call(document.querySelectorAll('[data-magic-bento-card]'));
  if (!cards.length) return;

  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var observer = !reducedMotion && 'IntersectionObserver' in window
    ? new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.12 })
    : null;

  cards.forEach(function (card, index) {
    card.classList.add('magic-bento-card');

    if (observer) {
      var bounds = card.getBoundingClientRect();
      var inViewport = bounds.top < window.innerHeight &&
        bounds.bottom > 0 &&
        bounds.left < window.innerWidth &&
        bounds.right > 0;

      card.classList.add('magic-bento-card--reveal');
      card.style.setProperty('--magic-bento-delay', Math.min(index % 6, 5) * 55 + 'ms');
      if (inViewport) card.classList.add('is-visible');
      observer.observe(card);
      if (inViewport) observer.unobserve(card);
    }

    card.addEventListener('focusin', function () {
      card.classList.add('is-visible');
      if (observer) observer.unobserve(card);
    });

    card.addEventListener('pointermove', function (event) {
      if (event.pointerType === 'touch') return;
      var bounds = card.getBoundingClientRect();
      card.style.setProperty('--magic-pointer-x', event.clientX - bounds.left + 'px');
      card.style.setProperty('--magic-pointer-y', event.clientY - bounds.top + 'px');
    });

    card.addEventListener('pointerleave', function () {
      card.style.removeProperty('--magic-pointer-x');
      card.style.removeProperty('--magic-pointer-y');
    });

    card.addEventListener('click', function (event) {
      if (reducedMotion || (event.target instanceof Element && event.target.closest('input, textarea, select, label'))) return;

      var bounds = card.getBoundingClientRect();
      var x = event.detail > 0 ? event.clientX - bounds.left : bounds.width / 2;
      var y = event.detail > 0 ? event.clientY - bounds.top : bounds.height / 2;
      card.style.setProperty('--magic-pointer-x', x + 'px');
      card.style.setProperty('--magic-pointer-y', y + 'px');
      card.classList.remove('magic-bento-card--clicked');
      void card.offsetWidth;
      card.classList.add('magic-bento-card--clicked');
      window.setTimeout(function () {
        card.classList.remove('magic-bento-card--clicked');
      }, 520);
    });
  });
})();

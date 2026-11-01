(function (root) {
  'use strict';

  function calculateOrbitLayout(count, width, height) {
    if (!Number.isInteger(count) || count <= 0 || !Number.isFinite(width) || width <= 0) {
      return { itemSize: 0, tracks: [] };
    }

    const stageWidth = Math.max(220, width);
    const stageHeight = Number.isFinite(height) && height > 0 ? height : stageWidth / 2.1;
    let itemSize = Math.min(100, stageWidth * 0.13, stageHeight * 0.25);
    const tracks = [];
    let remaining = count;
    let index = 0;
    let trackIndex = 0;

    while (remaining > 0) {
      const inset = itemSize / 2 + 12 + trackIndex * (itemSize + 12);
      const radiusX = Math.max(0, stageWidth / 2 - inset);
      const radiusY = Math.max(0, Math.min(stageHeight * 0.29, stageHeight / 2 - inset));
      const circumference = Math.PI * (3 * (radiusX + radiusY) - Math.sqrt((3 * radiusX + radiusY) * (radiusX + 3 * radiusY)));
      const capacity = Math.max(1, Math.floor(circumference / (itemSize + 14)));
      const itemCount = Math.min(remaining, capacity);
      const items = [];

      for (let item = 0; item < itemCount; item += 1) {
        items.push({
          index,
          angle: -Math.PI / 2 + (2 * Math.PI * item) / itemCount,
        });
        index += 1;
      }

      tracks.push({ radiusX, radiusY, items });
      remaining -= itemCount;
      trackIndex += 1;
    }

    if (tracks.length > 1) itemSize = Math.max(16, itemSize * 0.8);
    return { itemSize, tracks };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { calculateOrbitLayout };
  }

  if (!root.document) return;

  function initOrbit(orbit) {
    const stage = orbit.querySelector('[data-home-orbit-stage]');
    const itemsContainer = orbit.querySelector('[data-home-orbit-items]');
    const pathContainer = orbit.querySelector('[data-home-orbit-path]');
    const organizations = Array.from(orbit.querySelectorAll('.home-orbit__organization'));
    if (!stage || !itemsContainer || !pathContainer || !organizations.length) return;

    organizations.forEach(function (organization) {
      const image = organization.querySelector('img[data-fallback-src]');
      if (!image) return;
      function useFallback() {
        const fallback = image.dataset.fallbackSrc;
        if (fallback && image.src !== new URL(fallback, root.location.href).href) {
          image.src = fallback;
        }
      }
      image.addEventListener('error', useFallback);
      if (image.complete && image.naturalWidth === 0) useFallback();
    });

    const motionQuery = root.matchMedia('(prefers-reduced-motion: reduce)');
    let layout = null;
    let frameId = null;
    let startTime = null;
    let elapsedSeconds = 0;

    function draw(elapsed) {
      if (!layout) return;

      layout.tracks.forEach(function (track) {
        track.items.forEach(function (item) {
          const organization = organizations[item.index];
          if (!organization) return;

          const angle = item.angle + elapsed * 0.12;
          const x = Math.cos(angle) * track.radiusX;
          const y = Math.sin(angle) * track.radiusY;
          const depth = Math.max(-1, Math.min(1, track.radiusY ? y / track.radiusY : 0));
          const scale = 0.62 + ((depth + 1) / 2) * 0.62;
          const opacity = 0.5 + ((depth + 1) / 2) * 0.5;
          organization.style.setProperty('--orbit-item-size', `${layout.itemSize}px`);
          organization.style.left = `calc(50% + ${x}px)`;
          organization.style.top = `calc(50% + ${y}px)`;
          organization.style.transform = `translate3d(-50%, -50%, ${Math.round(depth * 42)}px) scale(${scale.toFixed(3)})`;
          organization.style.opacity = opacity.toFixed(3);
          organization.style.zIndex = String(depth < 0 ? 10 + Math.round((depth + 1) * 40) : 101 + Math.round(depth * 40));
        });
      });
    }

    function animate(timestamp) {
      if (startTime === null) startTime = timestamp - elapsedSeconds * 1000;
      elapsedSeconds = (timestamp - startTime) / 1000;
      draw(motionQuery.matches ? 0 : elapsedSeconds);
      frameId = null;
      if (!motionQuery.matches) frameId = root.requestAnimationFrame(animate);
    }

    function updateLayout() {
      const width = stage.getBoundingClientRect().width;
      if (!width) return;

      layout = calculateOrbitLayout(organizations.length, width, stage.getBoundingClientRect().height);
      pathContainer.replaceChildren();
      layout.tracks.forEach(function (track) {
        const path = root.document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
        path.setAttribute('cx', '50%');
        path.setAttribute('cy', '50%');
        path.setAttribute('rx', String(track.radiusX));
        path.setAttribute('ry', String(track.radiusY));
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', 'var(--color-border)');
        path.setAttribute('stroke-width', '1.5');
        pathContainer.appendChild(path);
      });
      draw(motionQuery.matches ? 0 : elapsedSeconds);
    }

    function updateMotion() {
      if (frameId !== null) {
        root.cancelAnimationFrame(frameId);
        frameId = null;
      }
      if (motionQuery.matches) {
        draw(0);
      } else {
        startTime = null;
        frameId = root.requestAnimationFrame(animate);
      }
    }

    orbit.classList.add('is-enhanced');
    updateLayout();

    if (typeof root.ResizeObserver === 'function') {
      const observer = new root.ResizeObserver(updateLayout);
      observer.observe(stage);
    } else {
      root.addEventListener('resize', updateLayout);
    }

    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', updateMotion);
    } else if (typeof motionQuery.addListener === 'function') {
      motionQuery.addListener(updateMotion);
    }
    updateMotion();
  }

  root.document.querySelectorAll('[data-home-orbit]').forEach(initOrbit);
})(typeof window !== 'undefined' ? window : globalThis);

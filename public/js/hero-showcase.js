(function () {
  'use strict';

  // Replace files in these folders; add or remove entries here to update the wall.
  var imageSets = {
    desktop: [
      { file: 'organization-directory.png', shape: 'wide' },
      { file: 'campus-events.png', shape: 'landscape' },
      { file: 'organization-profile.png', shape: 'portrait' },
      { file: 'officer-directory.png', shape: 'wide' },
      { file: 'organization-documents.png', shape: 'landscape' }
    ],
    mobile: [
      { file: 'organization-directory.png', shape: 'portrait' },
      { file: 'campus-events.png', shape: 'landscape' },
      { file: 'organization-profile.png', shape: 'wide' },
      { file: 'officer-directory.png', shape: 'portrait' },
      { file: 'organization-documents.png', shape: 'landscape' }
    ]
  };
  var placements = {
    desktop: [
      { left: '-2%', width: '48%', top: 0, duration: 36, entry: 45, angle: -0.8 },
      { left: '51%', width: '46%', top: 255, duration: 43, entry: 235, angle: 0.6 },
      { left: '2%', width: '44%', top: 485, duration: 39, entry: 520, angle: 0.5 },
      { left: '53%', width: '47%', top: 720, duration: 47, entry: 790, angle: -0.7 },
      { left: '-4%', width: '49%', top: 930, duration: 34, entry: 1060, angle: 0.7 },
      { left: '52%', width: '44%', top: 1195, duration: 45, entry: 1340, angle: 0.4 },
      { left: '3%', width: '46%', top: 1385, duration: 38, entry: 1570, angle: -0.6 },
      { left: '54%', width: '45%', top: 1645, duration: 49, entry: 1820, angle: 0.8 },
      { left: '-3%', width: '47%', top: 1840, duration: 35, entry: 2070, angle: 0.3 },
      { left: '50%', width: '48%', top: 2105, duration: 42, entry: 2250, angle: -0.5 }
    ],
    mobile: [
      { left: '-3%', width: '49%', top: 0, duration: 31, entry: 20, angle: -0.8 },
      { left: '51%', width: '47%', top: 150, duration: 38, entry: 165, angle: 0.7 },
      { left: '1%', width: '46%', top: 295, duration: 34, entry: 310, angle: 0.5 },
      { left: '53%', width: '48%', top: 455, duration: 42, entry: 465, angle: -0.6 },
      { left: '-4%', width: '49%', top: 585, duration: 36, entry: 615, angle: 0.7 },
      { left: '52%', width: '46%', top: 750, duration: 45, entry: 765, angle: 0.4 },
      { left: '2%', width: '47%', top: 890, duration: 33, entry: 915, angle: -0.7 },
      { left: '54%', width: '45%', top: 1030, duration: 40, entry: 1060, angle: 0.8 },
      { left: '-2%', width: '48%', top: 1190, duration: 35, entry: 1210, angle: 0.3 },
      { left: '50%', width: '49%', top: 1350, duration: 44, entry: 1360, angle: -0.5 }
    ]
  };

  function createTile(image, platform) {
    var tile = document.createElement('figure');
    tile.className = 'hero-showcase__tile hero-showcase__tile--' + image.shape;

    var preview = document.createElement('img');
    preview.src = '/images/hero-showcase/' + platform + '/' + image.file;
    preview.alt = '';
    preview.decoding = 'async';
    preview.draggable = false;
    preview.addEventListener('error', function () {
      tile.classList.add('is-missing');
      preview.remove();
    }, { once: true });

    tile.appendChild(preview);
    return tile;
  }

  function mountWall(wall) {
    var platform = wall.getAttribute('data-hero-showcase-wall');
    var images = imageSets[platform];
    var wallPlacements = placements[platform];
    if (!images || !images.length || !wallPlacements || !wallPlacements.length) return;

    var fragment = document.createDocumentFragment();
    var loopDistance = platform === 'mobile' ? 1500 : 2300;

    wallPlacements.forEach(function (placement, index) {
      var floatingTile = document.createElement('div');
      var image = images[index % images.length];
      var tile = createTile(image, platform);
      var loopCopy = createTile(image, platform);

      floatingTile.className = 'hero-showcase__float';
      floatingTile.style.setProperty('--float-left', placement.left);
      floatingTile.style.setProperty('--float-width', placement.width);
      floatingTile.style.setProperty('--float-top', placement.top + 'px');
      floatingTile.style.setProperty('--float-angle', placement.angle + 'deg');
      floatingTile.style.setProperty('--float-layer', String((index % 4) + 1));
      floatingTile.style.setProperty('--rise-duration', placement.duration + 's');
      floatingTile.style.setProperty(
        '--rise-delay',
        (-placement.duration * ((placement.top - placement.entry + loopDistance) % loopDistance) / loopDistance) + 's'
      );

      loopCopy.classList.add('hero-showcase__tile--loop-copy');
      loopCopy.setAttribute('aria-hidden', 'true');
      floatingTile.appendChild(tile);
      floatingTile.appendChild(loopCopy);
      fragment.appendChild(floatingTile);
    });

    wall.replaceChildren(fragment);
  }

  document.querySelectorAll('[data-hero-showcase-wall]').forEach(mountWall);
})();

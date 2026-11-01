import { mountDriftWall } from "../components/DriftWall.vanilla.js";

function makeOptions(element, organizations) {
  const width = element.clientWidth;
  const columns = width < 420 ? 3 : width < 560 ? 4 : 5;
  const items = organizations.length
    ? Array.from({ length: columns }, (_, column) => {
        const firstIndex = Math.floor(
          (column * organizations.length) / columns,
        );
        return [
          organizations[firstIndex % organizations.length],
          organizations[(firstIndex + 1) % organizations.length],
        ];
      }).flat()
    : [];
  const gap = width < 420 ? 8 : 12;
  return {
    items,
    columns,
    tileWidth: Math.max(
      64,
      Math.min(200, Math.floor(width / columns) - gap - 8),
    ),
    tileHeight: width < 420 ? 108 : 132,
    gap,
  };
}

document
  .querySelectorAll("[data-landing-drift-wall-root]")
  .forEach((element) => {
    const organizations = JSON.parse(element.dataset.items);
    for (let index = organizations.length - 1; index > 0; index--) {
      const randomIndex = Math.floor(Math.random() * (index + 1));
      [organizations[index], organizations[randomIndex]] = [
        organizations[randomIndex],
        organizations[index],
      ];
    }
    const wall = mountDriftWall(element, makeOptions(element, organizations));
    const observer = new ResizeObserver(() =>
      wall.update(makeOptions(element, organizations)),
    );
    observer.observe(element);
    element.addEventListener(
      "remove",
      () => {
        observer.disconnect();
        wall.destroy();
      },
      { once: true },
    );
  });

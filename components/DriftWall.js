import "./DriftWall.css";

const columnFactor = (index, variance) => {
  const pseudo = ((index * 0.6180339887 + 0.35) % 1) * 2 - 1;
  return 1 + variance * pseudo;
};

export function mountDriftWall(container, initialOptions) {
  let options = initialOptions;
  let columnItems = [];
  let columnMeta = [];
  let offsets = [];
  let velocities = [];
  let tracks = [];
  let activeTile = null;
  let hoveredColumn = -1;
  let wallHovered = false;
  let pointer = { x: 0, y: 0 };
  let dampedPointer = { x: 0, y: 0 };
  let lastTime = null;
  let frame = 0;
  let reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  container.classList.add("drift-wall");
  container.setAttribute("role", "group");
  container.setAttribute("aria-label", "Drifting wall of tiles");

  const applyTransform = (x, y) => {
    const { tilt = 16, turn = -14, roll = 0, depth = 120 } = options;
    container.firstElementChild.style.transform =
      `translate(-50%, -50%) scale(1.18) rotateX(${tilt + y}deg) ` +
      `rotateY(${turn + x}deg) rotateZ(${roll}deg) translateZ(${-depth}px)`;
  };

  const render = () => {
    const {
      items,
      columns,
      tileWidth,
      tileHeight,
      gap,
      radius = 14,
      perspective = 1200,
      lift = 64,
      dim = 0.55,
      grayscale = false,
      overlayColor = "#060010",
      fade = 0.6,
    } = options;
    const height = container.clientHeight || 600;
    columnItems = Array.from({ length: columns }, () => []);
    items.forEach((item, index) => columnItems[index % columns].push(item));
    columnItems = columnItems.map((column) =>
      column.length ? column : items.slice(0, 1),
    );
    columnMeta = columnItems.map((column) => {
      const copyHeight = Math.max(
        tileHeight + gap,
        column.length * (tileHeight + gap),
      );
      return {
        copyHeight,
        copies: Math.max(2, Math.ceil((height * 1.6) / copyHeight) + 1),
      };
    });
    offsets = columnMeta.map(
      (meta, index) => meta.copyHeight * ((index * 0.37) % 1),
    );
    velocities = columnItems.map(() => 0);

    container.style.setProperty("--dw-tile-w", `${tileWidth}px`);
    container.style.setProperty("--dw-tile-h", `${tileHeight}px`);
    container.style.setProperty("--dw-gap", `${gap}px`);
    container.style.setProperty("--dw-radius", `${radius}px`);
    container.style.setProperty("--dw-perspective", `${perspective}px`);
    container.style.setProperty("--dw-lift", `${lift}px`);
    container.style.setProperty("--dw-dim", String(dim));
    container.style.setProperty("--dw-gray", grayscale ? "1" : "0");
    container.style.setProperty("--dw-overlay", overlayColor);
    container.style.setProperty(
      "--dw-edge",
      `${Math.max(0, (1 - fade) * 100)}%`,
    );

    const plane = document.createElement("div");
    plane.className = "drift-wall__plane";
    tracks = [];
    columnItems.forEach((column, columnIndex) => {
      const columnElement = document.createElement("div");
      columnElement.className = "drift-wall__col";
      const track = document.createElement("div");
      track.className = "drift-wall__track";
      tracks.push(track);

      for (
        let copyIndex = 0;
        copyIndex < columnMeta[columnIndex].copies;
        copyIndex++
      ) {
        column.forEach((item, itemIndex) => {
          const id = `${columnIndex}-${copyIndex}-${itemIndex}`;
          const tile = item.href
            ? document.createElement("a")
            : document.createElement("div");
          tile.className = "drift-wall__tile";
          tile.dataset.tileId = id;
          tile.dataset.col = String(columnIndex);
          tile.setAttribute("aria-label", item.title || "tile");
          if (item.href) {
            tile.href = item.href;
            tile.target = "_blank";
            tile.rel = "noreferrer noopener";
          } else {
            tile.tabIndex = 0;
            tile.setAttribute("role", "button");
          }

          const inner = document.createElement("span");
          inner.className = "drift-wall__inner";
          const image = document.createElement("img");
          image.src = item.image;
          image.alt = item.title || "";
          image.loading = "lazy";
          image.decoding = "async";
          image.draggable = false;
          const overlay = document.createElement("span");
          overlay.className = "drift-wall__overlay";
          overlay.setAttribute("aria-hidden", "true");
          inner.append(image, overlay);
          tile.append(inner);
          track.append(tile);
        });
      }

      columnElement.append(track);
      plane.append(columnElement);
    });
    container.replaceChildren(plane);
    activeTile = null;
    applyTransform(dampedPointer.x, dampedPointer.y);
  };

  const setActiveTile = (tile) => {
    if (activeTile === tile) return;
    activeTile?.classList.remove("is-active");
    activeTile = tile;
    activeTile?.classList.add("is-active");
    hoveredColumn = tile ? Number(tile.dataset.col) : -1;
  };

  const onPointerMove = (event) => {
    const bounds = container.getBoundingClientRect();
    if (options.parallax !== 0 && !reduced && bounds.width && bounds.height) {
      pointer = {
        x: (event.clientX - bounds.left) / bounds.width - 0.5,
        y: (event.clientY - bounds.top) / bounds.height - 0.5,
      };
    }
    const tile = event.target.closest?.("[data-tile-id]");
    if (tile && container.contains(tile)) setActiveTile(tile);
  };
  const onPointerLeave = () => {
    wallHovered = false;
    pointer = { x: 0, y: 0 };
    setActiveTile(null);
  };
  const onPointerEnter = () => {
    wallHovered = true;
  };
  const onFocusIn = (event) =>
    setActiveTile(event.target.closest?.("[data-tile-id]") || null);
  const onFocusOut = (event) => {
    if (!container.contains(event.relatedTarget)) setActiveTile(null);
  };

  const animate = (timestamp) => {
    if (lastTime === null) lastTime = timestamp;
    const delta = Math.min(0.05, Math.max(0, timestamp - lastTime) / 1000);
    lastTime = timestamp;
    const maxTilt = (options.parallax ?? 0.6) * 8;
    const easePointer = 1 - Math.exp(-delta / 0.12);
    dampedPointer.x += (pointer.x * maxTilt - dampedPointer.x) * easePointer;
    dampedPointer.y += (-pointer.y * maxTilt - dampedPointer.y) * easePointer;
    if (container.firstElementChild)
      applyTransform(dampedPointer.x, dampedPointer.y);

    if (!reduced) {
      columnMeta.forEach((meta, index) => {
        const base =
          (options.speed ?? 42) *
          columnFactor(index, options.variance ?? 0.45) *
          (options.direction === "down" ? -1 : 1) *
          (index % 2 === 0 ? 1 : -1);
        const target =
          hoveredColumn === index || (wallHovered && options.pauseOnHover)
            ? 0
            : base;
        const ease = 1 - Math.exp(-delta / (target === 0 ? 0.16 : 0.28));
        velocities[index] += (target - velocities[index]) * ease;
        offsets[index] =
          (((offsets[index] + velocities[index] * delta) % meta.copyHeight) +
            meta.copyHeight) %
          meta.copyHeight;
        tracks[index]?.style.setProperty(
          "transform",
          `translate3d(0, ${-offsets[index]}px, 0)`,
        );
      });
    }
    frame = requestAnimationFrame(animate);
  };

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const onMotionChange = (event) => {
    reduced = event.matches;
  };
  motionQuery.addEventListener("change", onMotionChange);
  container.addEventListener("pointermove", onPointerMove);
  container.addEventListener("pointerenter", onPointerEnter);
  container.addEventListener("pointerleave", onPointerLeave);
  container.addEventListener("focusin", onFocusIn);
  container.addEventListener("focusout", onFocusOut);
  render();
  frame = requestAnimationFrame(animate);

  return {
    update(nextOptions) {
      options = nextOptions;
      render();
    },
    destroy() {
      cancelAnimationFrame(frame);
      motionQuery.removeEventListener("change", onMotionChange);
      container.removeEventListener("pointermove", onPointerMove);
      container.removeEventListener("pointerenter", onPointerEnter);
      container.removeEventListener("pointerleave", onPointerLeave);
      container.removeEventListener("focusin", onFocusIn);
      container.removeEventListener("focusout", onFocusOut);
      container.replaceChildren();
    },
  };
}

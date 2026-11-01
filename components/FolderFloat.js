import Matter from "matter-js";
import "./FolderFloat.css";

const { Bodies, Body, Composite, Engine } = Matter;
const PAD = 28;
const CHAR = 6.8;
const GAP = 12;
const ROW = 52;
const DRAG_MIN = 4;
const ZONE_PAD = 8;

const jitter = (index) => {
  const value = Math.sin(index * 12.9898 + 4.1414) * 43758.5453;
  return value - Math.floor(value);
};

function layout(items, spread, lift, tilt, sizes) {
  const rows = [];
  let row = [];
  let width = 0;
  items.forEach((item, index) => {
    const itemWidth = sizes[index]?.w ?? PAD + item.label.length * CHAR;
    if (row.length && width + GAP + itemWidth > spread * 2) {
      rows.push({ items: row, width });
      row = [];
      width = 0;
    }
    row.push({ index, width: itemWidth });
    width += (row.length > 1 ? GAP : 0) + itemWidth;
  });
  if (row.length) rows.push({ items: row, width });

  const positions = [];
  rows.forEach((currentRow, rowIndex) => {
    let x = -currentRow.width / 2;
    const shift = (rowIndex % 2 ? 1 : -1) * Math.min(16, spread * 0.1);
    currentRow.items.forEach(({ index, width: itemWidth }) => {
      const random = jitter(index);
      positions[index] = {
        x: x + itemWidth / 2 + shift + (random - 0.5) * 6,
        y: -lift - rowIndex * ROW - random * 6,
        rotation: tilt * (random * 2 - 1),
      };
      x += itemWidth + GAP;
    });
  });
  return positions;
}

export function mountFolderFloat(root, configuration) {
  const {
    items = [],
    label = "Design feedback",
    sublabel = "",
    trigger = "hover",
    defaultOpen = false,
    closeOnSelect = true,
    physics = true,
    drift = 0.5,
    onSelect,
    onOpenChange,
    folderColor = "#3f3f46",
    frontColor = "#52525b",
    paperColor = "#f5f5f5",
    itemColor = "#f5f5f5",
    itemTextColor = "#18181b",
    labelColor = "#f5f5f5",
    width = 200,
    height = 148,
    radius = 14,
    spread: initialSpread = 180,
    lift = 26,
    tilt = 8,
    flapAngle = 34,
    restAngle = 16,
    openDuration = 520,
    stagger = 45,
    bounce = 0.3,
    className = "",
  } = configuration;
  let spread = initialSpread;
  const list = items.map((item) =>
    typeof item === "string" ? { label: item, value: item } : item,
  );
  const count = list.length;
  const subtitle = sublabel || `${count} ${count === 1 ? "note" : "notes"}`;
  const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const world = {
    engine: null,
    bodies: [],
    sizes: [],
    raf: 0,
    last: 0,
    started: 0,
    drag: null,
    zone: null,
    live: false,
  };
  let isOpen = defaultOpen;
  let isLive = false;
  let popTimer;
  let liveTimer;
  let buttons = [];
  let sizes = [];
  let positions = [];

  root.classList.add("folder-float", ...className.split(/\s+/).filter(Boolean));
  root.dataset.trigger = trigger;
  root.style.setProperty("--ff-w", `${width}px`);
  root.style.setProperty("--ff-h", `${height}px`);
  root.style.setProperty("--ff-r", `${radius}px`);
  root.style.setProperty("--ff-back", folderColor);
  root.style.setProperty("--ff-front", frontColor);
  root.style.setProperty("--ff-paper", paperColor);
  root.style.setProperty("--ff-item", itemColor);
  root.style.setProperty("--ff-item-ink", itemTextColor);
  root.style.setProperty("--ff-label", labelColor);
  root.style.setProperty("--ff-spread", `${spread}px`);
  root.style.setProperty("--ff-lift", `${lift}px`);
  root.style.setProperty("--ff-angle", `${flapAngle}deg`);
  root.style.setProperty("--ff-rest", `${restAngle}deg`);
  root.style.setProperty("--ff-open", `${openDuration}ms`);
  root.style.setProperty("--ff-close", `${Math.round(openDuration * 0.6)}ms`);
  root.style.setProperty("--ff-stagger", `${stagger}ms`);
  root.style.setProperty("--ff-n", String(count));
  root.style.setProperty(
    "--ff-spring",
    `cubic-bezier(0.34, ${(1 + bounce * 1.9).toFixed(2)}, 0.64, 1)`,
  );

  const itemLayer = document.createElement("div");
  itemLayer.className = "folder-float__items";
  const folder = document.createElement("div");
  folder.className = "folder-float__folder";
  const back = document.createElement("span");
  back.className = "folder-float__back";
  back.setAttribute("aria-hidden", "true");
  const paper = document.createElement("span");
  paper.className = "folder-float__paper";
  paper.setAttribute("aria-hidden", "true");
  const front = document.createElement("span");
  front.className = "folder-float__front";
  front.setAttribute("aria-hidden", "true");
  const folderLabel = document.createElement("span");
  folderLabel.className = "folder-float__label";
  folderLabel.textContent = label;
  const folderSubtitle = document.createElement("span");
  folderSubtitle.className = "folder-float__sub";
  folderSubtitle.textContent = subtitle;
  front.append(folderLabel, folderSubtitle);
  const triggerButton = document.createElement("button");
  triggerButton.type = "button";
  triggerButton.className = "folder-float__trigger";
  triggerButton.setAttribute("aria-label", `${label}, ${subtitle}`);
  folder.append(back, paper, front, triggerButton);

  buttons = list.map((item, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "folder-float__item";
    button.tabIndex = isOpen ? 0 : -1;
    button.setAttribute("aria-hidden", String(!isOpen));
    button.style.setProperty("--i", String(index));
    const text = document.createElement("span");
    text.className = "folder-float__drift";
    text.textContent = item.label;
    button.append(text);
    itemLayer.append(button);
    return button;
  });
  root.replaceChildren(itemLayer, folder);

  const applyPositions = () => {
    positions = layout(list, spread, lift, tilt, sizes);
    buttons.forEach((button, index) => {
      const position = positions[index];
      button.style.setProperty("--x", `${position.x.toFixed(1)}px`);
      button.style.setProperty("--y", `${position.y.toFixed(1)}px`);
      button.style.setProperty("--r", `${position.rotation.toFixed(2)}deg`);
    });
  };

  const measure = () => {
    const next = buttons.map((button) => ({
      w: button.offsetWidth,
      h: button.offsetHeight,
    }));
    if (next.length && next.every((size) => size.w > 0 && size.h > 0)) {
      sizes = next;
      applyPositions();
    }
  };

  const setLive = (next) => {
    isLive = next;
    world.live = next;
    root.toggleAttribute("data-live", next);
  };

  const stopPhysics = () => {
    clearTimeout(liveTimer);
    cancelAnimationFrame(world.raf);
    world.raf = 0;
    if (world.engine) {
      world.bodies.forEach((body, index) => {
        const button = buttons[index];
        if (!button) return;
        button.style.setProperty("--x", `${body.position.x.toFixed(1)}px`);
        button.style.setProperty(
          "--y",
          `${(body.position.y - world.sizes[index].h / 2).toFixed(1)}px`,
        );
      });
      Composite.clear(world.engine.world, false, true);
      Engine.clear(world.engine);
      world.engine = null;
    }
    world.bodies = [];
    world.drag = null;
    setLive(false);
  };

  const notifyOpenChange = (next) => {
    if (isOpen === next) return;
    isOpen = next;
    root.toggleAttribute("data-open", next);
    triggerButton.setAttribute("aria-expanded", String(next));
    buttons.forEach((button) => {
      button.tabIndex = next ? 0 : -1;
      button.setAttribute("aria-hidden", String(!next));
    });
    onOpenChange?.(next);
  };

  const setOpen = (next) => {
    if (!next) stopPhysics();
    notifyOpenChange(next);
    clearTimeout(liveTimer);
    if (!next || !physics || reducedQuery.matches) return;
    liveTimer = setTimeout(
      startPhysics,
      openDuration + (count - 1) * stagger + 80,
    );
  };

  function startPhysics() {
    if (world.engine || buttons.some((button) => !button)) return;
    const engine = Engine.create({ gravity: { x: 0, y: 0 } });
    engine.enableSleeping = false;
    world.engine = engine;
    world.sizes = buttons.map((button) => ({
      w: button.offsetWidth,
      h: button.offsetHeight,
    }));
    const ys = positions.map((position) => position.y);
    const zone = {
      left: -spread - ZONE_PAD,
      right: spread + ZONE_PAD,
      top: Math.min(...ys) - ZONE_PAD,
      bottom: -lift + Math.max(...world.sizes.map((size) => size.h)),
    };
    world.zone = zone;
    world.bodies = buttons.map((button, index) => {
      const { w: bodyWidth, h: bodyHeight } = world.sizes[index];
      const body = Bodies.rectangle(
        positions[index].x,
        positions[index].y + bodyHeight / 2,
        bodyWidth,
        bodyHeight,
        {
          chamfer: { radius: Math.min(bodyHeight / 2 - 1, 16) },
          restitution: 0.55,
          friction: 0,
          frictionAir: 0.08,
          inertia: Infinity,
        },
      );
      body.plugin = { phase: jitter(index) * Math.PI * 2 };
      return body;
    });
    const wallThickness = 80;
    const walls = [
      Bodies.rectangle(
        (zone.left + zone.right) / 2,
        zone.top - wallThickness / 2,
        zone.right - zone.left + 2 * wallThickness,
        wallThickness,
        { isStatic: true },
      ),
      Bodies.rectangle(
        (zone.left + zone.right) / 2,
        zone.bottom + wallThickness / 2,
        zone.right - zone.left + 2 * wallThickness,
        wallThickness,
        { isStatic: true },
      ),
      Bodies.rectangle(
        zone.left - wallThickness / 2,
        (zone.top + zone.bottom) / 2,
        wallThickness,
        zone.bottom - zone.top + 2 * wallThickness,
        { isStatic: true },
      ),
      Bodies.rectangle(
        zone.right + wallThickness / 2,
        (zone.top + zone.bottom) / 2,
        wallThickness,
        zone.bottom - zone.top + 2 * wallThickness,
        { isStatic: true },
      ),
    ];
    Composite.add(engine.world, [...world.bodies, ...walls]);
    setLive(true);
    world.last = 0;
    world.started = performance.now();

    const tick = (now) => {
      if (!world.engine) return;
      const delta = world.last ? Math.min(32, now - world.last) : 16;
      world.last = now;
      const time = (now - world.started) / 1000;
      const strength = drift * 0.00005 * Math.min(1, time / 2);
      world.bodies.forEach((body, index) => {
        if (world.drag?.index === index) return;
        const phase = body.plugin.phase;
        Body.applyForce(body, body.position, {
          x: Math.sin(time * 0.9 + phase) * strength * body.mass,
          y: Math.cos(time * 1.3 + phase * 1.7) * strength * body.mass,
        });
      });
      Engine.update(world.engine, delta);
      world.bodies.forEach((body, index) => {
        buttons[index]?.style.setProperty(
          "--x",
          `${body.position.x.toFixed(1)}px`,
        );
        buttons[index]?.style.setProperty(
          "--y",
          `${(body.position.y - world.sizes[index].h / 2).toFixed(1)}px`,
        );
      });
      world.raf = requestAnimationFrame(tick);
    };
    world.raf = requestAnimationFrame(tick);
  }

  const selectItem = (item, index) => {
    onSelect?.(item.value, index);
    clearTimeout(popTimer);
    buttons[index]?.setAttribute("data-pop", "");
    popTimer = setTimeout(
      () => buttons[index]?.removeAttribute("data-pop"),
      320,
    );
    if (closeOnSelect) setOpen(false);
  };

  const pointerAt = (event) => {
    const bounds = itemLayer.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };
  const onPointerDown = (event, index) => {
    if (!world.live || event.button !== 0) return;
    const body = world.bodies[index];
    if (!body) return;
    const point = pointerAt(event);
    world.drag = {
      index,
      id: event.pointerId,
      dx: body.position.x - point.x,
      dy: body.position.y - point.y,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {}
  };
  const onPointerMove = (event, index) => {
    const drag = world.drag;
    if (!drag || drag.index !== index || drag.id !== event.pointerId) return;
    if (
      !drag.moved &&
      Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >=
        DRAG_MIN
    ) {
      drag.moved = true;
      event.currentTarget.setAttribute("data-drag", "");
    }
    if (!drag.moved) return;
    const body = world.bodies[index];
    const size = world.sizes[index];
    const point = pointerAt(event);
    const x = Math.min(
      world.zone.right - size.w / 2,
      Math.max(world.zone.left + size.w / 2, point.x + drag.dx),
    );
    const y = Math.min(
      world.zone.bottom - size.h / 2,
      Math.max(world.zone.top + size.h / 2, point.y + drag.dy),
    );
    Body.setVelocity(body, {
      x: (x - body.position.x) * 0.6,
      y: (y - body.position.y) * 0.6,
    });
    Body.setPosition(body, { x, y });
  };
  const onPointerUp = (event, index) => {
    const drag = world.drag;
    if (!drag || drag.index !== index || drag.id !== event.pointerId) return;
    world.drag = null;
    event.currentTarget.removeAttribute("data-drag");
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {}
    if (!drag.moved && event.type === "pointerup")
      selectItem(list[index], index);
  };

  buttons.forEach((button, index) => {
    button.addEventListener("pointerdown", (event) =>
      onPointerDown(event, index),
    );
    button.addEventListener("pointermove", (event) =>
      onPointerMove(event, index),
    );
    button.addEventListener("pointerup", (event) => onPointerUp(event, index));
    button.addEventListener("pointercancel", (event) =>
      onPointerUp(event, index),
    );
    button.addEventListener("click", (event) => {
      if (!world.live || event.detail === 0) selectItem(list[index], index);
    });
  });
  triggerButton.setAttribute("aria-expanded", String(isOpen));
  triggerButton.addEventListener("click", () => setOpen(!isOpen));
  const onRootPointerEnter = () => {
    if (trigger === "hover") setOpen(true);
  };
  const onRootPointerLeave = () => {
    if (trigger === "hover" && !world.drag) setOpen(false);
  };
  const onRootKeyDown = (event) => {
    if (event.key === "Escape" && isOpen) {
      event.stopPropagation();
      setOpen(false);
    }
  };
  const onReducedMotionChange = (event) => {
    if (event.matches) stopPhysics();
    else if (isOpen && physics) setOpen(true);
  };
  root.addEventListener("pointerenter", onRootPointerEnter);
  root.addEventListener("pointerleave", onRootPointerLeave);
  root.addEventListener("keydown", onRootKeyDown);
  reducedQuery.addEventListener("change", onReducedMotionChange);

  root.toggleAttribute("data-open", isOpen);
  root.toggleAttribute("data-physics", physics);
  measure();
  document.fonts?.ready.then(measure);
  if (isOpen) setOpen(true);

  return {
    updateSpread(nextSpread) {
      if (Math.abs(spread - nextSpread) < 1) return;
      stopPhysics();
      spread = nextSpread;
      measure();
      if (isOpen) setOpen(true);
    },
    destroy() {
      clearTimeout(popTimer);
      stopPhysics();
      reducedQuery.removeEventListener("change", onReducedMotionChange);
      root.removeEventListener("pointerenter", onRootPointerEnter);
      root.removeEventListener("pointerleave", onRootPointerLeave);
      root.removeEventListener("keydown", onRootKeyDown);
      root.replaceChildren();
    },
  };
}

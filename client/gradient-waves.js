import mountGradientWaves from "../src/GradientWaves.js";

const root = document.getElementById("gradientwaves-root");
if (root) {
  const viewport = window.matchMedia("(max-width: 760px)");
  let dispose = null;

  const sync = () => {
    if (viewport.matches) {
      dispose?.();
      dispose = null;
      return;
    }
    if (dispose) return;

    dispose = mountGradientWaves(root, {
      horizonColor: "#1B3157",
      waveColor: "#427CE0",
      crestColor: "#BBD5FF",
      backgroundColor: "transparent",
      lightMode: false,
      speed: 0.24,
      amplitude: 2.2,
      brightness: 0.95,
      opacity: 0.78,
      grain: 0.04,
      dpr: 1.5,
    });
  };

  const cleanup = () => {
    viewport.removeEventListener("change", sync);
    dispose?.();
    dispose = null;
  };

  sync();
  viewport.addEventListener("change", sync);
  window.addEventListener("pagehide", cleanup, { once: true });
}

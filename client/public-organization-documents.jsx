import { mountFolderFloat } from "../components/FolderFloat.vanilla.js";

document.querySelectorAll("[data-document-folder-root]").forEach((element) => {
  const categories = JSON.parse(element.dataset.documentCategories);
  const spread = () =>
    Math.min(180, Math.max(60, (element.clientWidth - 200) / 2));
  const folder = mountFolderFloat(element, {
    items: categories.map(({ value, label }) => ({ value, label })),
    label: "Organization Documents",
    sublabel: `${categories.length} document categories`,
    trigger: "hover",
    spread: spread(),
  });
  const observer = new ResizeObserver(() => folder.updateSpread(spread()));
  observer.observe(element);
  window.addEventListener(
    "pagehide",
    () => {
      observer.disconnect();
      folder.destroy();
    },
    { once: true },
  );
});

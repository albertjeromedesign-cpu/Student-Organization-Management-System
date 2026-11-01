import { mountFolderFloat } from "../components/FolderFloat.js";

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
    onSelect(category) {
      element.closest("[data-organization-documents]").dispatchEvent(
        new CustomEvent("organization-document-category-selected", {
          bubbles: true,
          detail: { category },
        }),
      );
    },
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

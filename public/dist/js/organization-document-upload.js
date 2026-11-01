(() => {
  const categorySelect = document.querySelector('#document-category');
  const positionsSelect = document.querySelector('#document-authorized-positions');
  if (!categorySelect || !positionsSelect) return;

  function updateAuthorizedPositions() {
    const selected = categorySelect.selectedOptions[0];
    let positions = [];
    if (selected && selected.value) {
      try {
        positions = JSON.parse(selected.dataset.authorizedPositions || '[]');
      } catch (error) {
        console.error('Unable to read authorized organization document positions.', error);
      }
    }

    positionsSelect.replaceChildren();
    if (!positions.length) {
      const placeholder = document.createElement('option');
      placeholder.textContent = 'Select a category to view its authorized positions';
      positionsSelect.append(placeholder);
      return;
    }

    for (const position of positions) {
      const option = document.createElement('option');
      option.textContent = position;
      option.selected = true;
      positionsSelect.append(option);
    }
    positionsSelect.size = Math.max(2, positions.length);
  }

  categorySelect.addEventListener('change', updateAuthorizedPositions);
  updateAuthorizedPositions();
})();

document.querySelectorAll('[data-organization-documents]').forEach((section) => {
  const folderView = section.querySelector('[data-folder-view]');
  const folderRoot = section.querySelector('[data-document-folder-root]');
  const contents = Array.from(section.querySelectorAll('[data-folder-contents]'));

  if (!folderView || !folderRoot || !contents.length) return;

  function showFolderView() {
    folderView.hidden = false;
    contents.forEach((panel) => {
      panel.hidden = true;
    });
  }

  section.addEventListener('organization-document-category-selected', (event) => {
    const selectedPanel = contents.find(
      (panel) => panel.dataset.folderContents === event.detail.category
    );
    if (!selectedPanel) return;

    folderView.hidden = true;
    contents.forEach((panel) => {
      panel.hidden = panel !== selectedPanel;
    });
    selectedPanel.querySelector('h3')?.focus();
  });

  section.querySelectorAll('[data-back-to-folders]').forEach((button) => {
    button.addEventListener('click', () => {
      showFolderView();
      folderRoot.querySelector('.folder-float__trigger')?.focus();
    });
  });

  contents.forEach((panel) => {
    const heading = panel.querySelector('h3');
    if (heading) heading.tabIndex = -1;
  });
});

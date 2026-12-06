function initializePublicOrganizationProfile() {
  const tablist = document.querySelector('[data-organization-profile-tabs]');
  const tabs = Array.from(document.querySelectorAll('[data-organization-profile-tab]'));
  const panels = Array.from(document.querySelectorAll('[data-organization-profile-panel]'));

  if (tablist && tabs.length && panels.length) {
    function activateTab(tab, updateLocation) {
      const selectedName = tab.dataset.organizationProfileTab;
      tabs.forEach((candidate) => {
        const selected = candidate === tab;
        candidate.setAttribute('aria-selected', String(selected));
        candidate.tabIndex = selected ? 0 : -1;
        candidate.classList.toggle('is-active', selected);
      });
      panels.forEach((panel) => {
        panel.hidden = panel.dataset.organizationProfilePanel !== selectedName;
      });
      if (updateLocation) {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}#${selectedName}`,
        );
      }
    }

    tablist.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-organization-profile-tab]');
      if (tab) activateTab(tab, true);
    });

    tablist.addEventListener('keydown', (event) => {
      const currentIndex = tabs.indexOf(event.target.closest('[data-organization-profile-tab]'));
      if (currentIndex < 0) return;

      let nextIndex;
      if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = tabs.length - 1;
      else return;

      event.preventDefault();
      tabs[nextIndex].focus();
      activateTab(tabs[nextIndex], true);
    });

    const requestedTab = window.location.hash.slice(1);
    const initialTab = tabs.find((tab) => tab.dataset.organizationProfileTab === requestedTab);
    if (initialTab) activateTab(initialTab, false);
  }

  const dialog = document.querySelector('[data-join-organization-dialog]');
  if (!dialog) return;

  document.querySelectorAll('[data-join-organization-open]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
    });
  });
  dialog.querySelectorAll('[data-join-organization-close]').forEach((button) => {
    button.addEventListener('click', () => dialog.close());
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializePublicOrganizationProfile);
} else {
  initializePublicOrganizationProfile();
}

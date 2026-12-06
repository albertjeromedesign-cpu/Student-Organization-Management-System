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
  if (dialog) {
    document.querySelectorAll('[data-join-organization-open]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!dialog.open) dialog.showModal();
      });
    });
    dialog.querySelectorAll('[data-join-organization-close]').forEach((button) => {
      button.addEventListener('click', () => dialog.close());
    });
  }

  const postTextareaResizers = new WeakMap();
  document.querySelectorAll('[data-post-autoresize]').forEach((textarea) => {
    const resizeTextarea = () => {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.max(textarea.scrollHeight, 44)}px`;
    };
    postTextareaResizers.set(textarea, resizeTextarea);
    textarea.addEventListener('input', resizeTextarea);
    resizeTextarea();
  });

  const editDialog = document.querySelector('[data-post-edit-modal]');
  const editForm = editDialog?.querySelector('[data-post-edit-form]');
  const deleteDialog = document.querySelector('[data-post-delete-modal]');
  const deleteForm = deleteDialog?.querySelector('[data-post-delete-form]');
  const modalFocusReturns = new WeakMap();
  let editingPost = null;
  let deletingPost = null;

  const postMenus = Array.from(document.querySelectorAll('[data-post-menu]'));
  const closePostMenu = (menu, restoreFocus = false) => {
    const trigger = menu.querySelector('[data-post-menu-trigger]');
    const panel = menu.querySelector('[data-post-menu-panel]');
    if (!trigger || !panel) return;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  };

  postMenus.forEach((menu) => {
    const trigger = menu.querySelector('[data-post-menu-trigger]');
    const panel = menu.querySelector('[data-post-menu-panel]');
    const editAction = menu.querySelector('[data-post-edit-action]');
    const deleteAction = menu.querySelector('[data-post-delete-action]');
    if (!trigger || !panel) return;

    trigger.addEventListener('click', () => {
      const shouldOpen = panel.hidden;
      postMenus.forEach((otherMenu) => closePostMenu(otherMenu));
      if (!shouldOpen) return;
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      panel.querySelector('[role="menuitem"]')?.focus();
    });

    editAction?.addEventListener('click', () => {
      closePostMenu(menu);
      const post = menu.closest('.organization-feed__post');
      if (!post || !editDialog || !editForm) return;

      editingPost = post;
      editForm.reset();
      editForm.action = editAction.dataset.postEditUrl;
      const textarea = editForm.querySelector('[data-post-edit-content]');
      const currentImage = post.querySelector('.organization-feed__image');
      const preview = editForm.querySelector('[data-post-edit-preview]');
      const previewImage = editForm.querySelector('[data-post-edit-preview-image]');
      const removeImageLabel = editForm.querySelector('[data-post-remove-current-image-label]');
      const fileName = editForm.querySelector('[data-post-image-name]');
      const removeSelectedImage = editForm.querySelector('[data-post-image-remove]');
      const returnFocus = menu.querySelector('[data-post-menu-trigger]');

      if (currentImage && preview && previewImage && removeImageLabel) {
        previewImage.src = currentImage.src;
        preview.hidden = false;
        removeImageLabel.hidden = false;
      } else {
        if (preview) preview.hidden = true;
        if (previewImage) previewImage.removeAttribute('src');
        if (removeImageLabel) removeImageLabel.hidden = true;
      }
      if (textarea) textarea.value = post.querySelector('.organization-feed__content')?.textContent || '';
      if (fileName) fileName.textContent = 'No photo selected';
      if (removeSelectedImage) removeSelectedImage.hidden = true;
      modalFocusReturns.set(editDialog, returnFocus);
      editDialog.showModal();
      postTextareaResizers.get(textarea)?.();
      textarea?.focus();
    });

    deleteAction?.addEventListener('click', () => {
      closePostMenu(menu);
      const post = menu.closest('.organization-feed__post');
      if (!post || !deleteDialog || !deleteForm) return;

      deletingPost = post;
      deleteForm.reset();
      deleteForm.action = deleteAction.dataset.postDeleteUrl;
      modalFocusReturns.set(deleteDialog, menu.querySelector('[data-post-menu-trigger]'));
      deleteDialog.showModal();
      deleteForm.querySelector('[data-post-modal-cancel]')?.focus();
    });

    panel.addEventListener('keydown', (event) => {
      const items = Array.from(panel.querySelectorAll('[role="menuitem"]'));
      const currentIndex = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = (currentIndex + direction + items.length) % items.length;
        items[nextIndex]?.focus();
      }
    });
  });

  [editDialog, deleteDialog].forEach((dialog) => {
    if (!dialog) return;
    const form = dialog.querySelector('form');
    const clearError = () => {
      const error = dialog.querySelector('[role="alert"]');
      if (!error) return;
      error.hidden = true;
      error.textContent = '';
    };

    dialog.addEventListener('cancel', (event) => {
      if (form?.dataset.pending === 'true') event.preventDefault();
    });
    dialog.addEventListener('close', () => {
      if (form?.dataset.pending !== 'true') form?.reset();
      clearError();
      if (dialog === editDialog) editingPost = null;
      if (dialog === deleteDialog) deletingPost = null;
      const returnFocus = modalFocusReturns.get(dialog);
      modalFocusReturns.delete(dialog);
      if (returnFocus?.isConnected) returnFocus.focus();
    });
    dialog.querySelectorAll('[data-post-modal-cancel]').forEach((button) => {
      button.addEventListener('click', () => {
        if (form?.dataset.pending === 'true') return;
        dialog.close();
      });
    });
  });

  const managementFetch = async (form, multipart) => {
    const response = await window.fetch(form.action, {
      method: 'POST',
      body: multipart
        ? new FormData(form)
        : new URLSearchParams(new FormData(form)),
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error('The server returned an invalid response. Please try again.');
    }
    if (!response.ok || result?.success !== true) {
      throw new Error(result?.message || 'Unable to save this post. Please try again.');
    }
    return result;
  };

  if (editForm && editDialog) {
    editForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (editForm.dataset.pending === 'true') return;

      const textarea = editForm.querySelector('[data-post-edit-content]');
      const errorMessage = editForm.querySelector('[data-post-edit-error]');
      const submitButton = editForm.querySelector('[data-post-edit-submit]');
      if (!textarea || !errorMessage || !submitButton) return;
      if (!textarea.value.trim()) {
        errorMessage.textContent = 'Post text cannot be empty.';
        errorMessage.hidden = false;
        textarea.focus();
        return;
      }

      editForm.dataset.pending = 'true';
      submitButton.disabled = true;
      errorMessage.hidden = true;
      errorMessage.textContent = '';
      try {
        const result = await managementFetch(editForm, true);
        if (
          !editingPost?.isConnected
          || typeof result.content !== 'string'
          || (result.imagePath !== null && typeof result.imagePath !== 'string')
        ) {
          throw new Error('The server returned an invalid post update. Please try again.');
        }

        const content = editingPost.querySelector('.organization-feed__content');
        const footer = editingPost.querySelector('.organization-feed__post-footer');
        if (!content || !footer) {
          throw new Error('The post could not be updated on this page. Please refresh and try again.');
        }
        content.textContent = result.content;
        let image = editingPost.querySelector('.organization-feed__image');
        if (result.imagePath) {
          if (!image) {
            image = document.createElement('img');
            image.className = 'organization-feed__image';
            image.alt = `Photo shared by ${editingPost.querySelector('.organization-feed__publisher strong')?.textContent || 'the organization'}`;
            image.loading = 'lazy';
            editingPost.insertBefore(image, footer);
          }
          image.src = result.imagePath;
        } else {
          image?.remove();
        }
        editDialog.close();
      } catch (error) {
        errorMessage.textContent = error.message || 'Unable to save this post. Please try again.';
        errorMessage.hidden = false;
      } finally {
        delete editForm.dataset.pending;
        submitButton.disabled = false;
      }
    });
  }

  if (deleteForm && deleteDialog) {
    deleteForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (deleteForm.dataset.pending === 'true') return;

      const errorMessage = deleteForm.querySelector('[data-post-delete-error]');
      const submitButton = deleteForm.querySelector('[data-post-delete-submit]');
      if (!errorMessage || !submitButton) return;

      deleteForm.dataset.pending = 'true';
      submitButton.disabled = true;
      errorMessage.hidden = true;
      errorMessage.textContent = '';
      try {
        const result = await managementFetch(deleteForm, false);
        if (!deletingPost?.isConnected || Number(result.postId) !== Number(deletingPost.dataset.postId)) {
          throw new Error('The server returned an invalid deletion result. Please try again.');
        }

        const deletedPost = deletingPost;
        const postList = deletedPost.closest('.organization-feed__list');
        deletedPost.remove();
        if (postList && !postList.querySelector('.organization-feed__post')) {
          const emptyState = document.createElement('div');
          const iconBadge = document.createElement('span');
          const icon = document.createElement('i');
          const heading = document.createElement('h3');
          const description = document.createElement('p');
          emptyState.className = 'organization-feed__empty';
          emptyState.setAttribute('role', 'status');
          iconBadge.className = 'organization-feed__empty-icon';
          iconBadge.setAttribute('aria-hidden', 'true');
          icon.className = 'nav-icon';
          icon.setAttribute('data-lucide', 'megaphone');
          icon.setAttribute('aria-hidden', 'true');
          iconBadge.append(icon);
          heading.textContent = 'No posts on this page';
          description.textContent = 'There are no published posts to show here.';
          emptyState.append(iconBadge, heading, description);
          postList.replaceWith(emptyState);
          window.OrbitLucideIcons?.initialize(emptyState);
        }

        const nextPostTrigger = deletedPost.nextElementSibling
          ?.querySelector('[data-post-menu-trigger]')
          || postList?.querySelector('.organization-feed__post [data-post-menu-trigger]');
        const feedPanel = deleteDialog.closest('.organization-feed');
        if (feedPanel && !nextPostTrigger) feedPanel.setAttribute('tabindex', '-1');
        modalFocusReturns.set(deleteDialog, nextPostTrigger || feedPanel);
        deleteDialog.close();
      } catch (error) {
        errorMessage.textContent = error.message || 'Unable to delete this post. Please try again.';
        errorMessage.hidden = false;
      } finally {
        delete deleteForm.dataset.pending;
        submitButton.disabled = false;
      }
    });
  }

  document.addEventListener('click', (event) => {
    postMenus.forEach((menu) => {
      if (!menu.contains(event.target)) closePostMenu(menu);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const openMenu = postMenus.find((menu) => (
      menu.querySelector('[data-post-menu-panel]')?.hidden === false
    ));
    if (!openMenu) return;
    event.preventDefault();
    closePostMenu(openMenu, true);
  });

  document.querySelectorAll('[data-post-image-input]').forEach((input) => {
    const form = input.closest('form');
    const fileName = form?.querySelector('[data-post-image-name]');
    const removeButton = form?.querySelector('[data-post-image-remove]');
    if (!fileName || !removeButton) return;

    const updateSelection = () => {
      const selectedFile = input.files?.[0];
      fileName.textContent = selectedFile?.name || 'No photo selected';
      removeButton.hidden = !selectedFile;
    };
    input.addEventListener('change', updateSelection);
    updateSelection();
    removeButton.addEventListener('click', () => {
      input.value = '';
      updateSelection();
    });
  });

  document.querySelectorAll('[data-post-like-form]').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.pending === 'true') return;

      const button = form.querySelector('button[type="submit"]');
      const label = button?.querySelector('[data-post-like-label]');
      const count = button?.querySelector('[data-post-like-count]');
      const errorMessage = form.querySelector('[data-post-like-error]');
      if (!button || !label || !count || !errorMessage) return;

      const previousState = {
        liked: button.getAttribute('aria-pressed') === 'true',
        count: count.textContent,
        label: label.textContent,
        ariaLabel: button.getAttribute('aria-label'),
        wasDisabled: button.disabled,
      };
      const restorePreviousState = () => {
        button.classList.toggle('is-liked', previousState.liked);
        button.setAttribute('aria-pressed', String(previousState.liked));
        label.textContent = previousState.label;
        count.textContent = previousState.count;
        button.setAttribute('aria-label', previousState.ariaLabel);
      };

      form.dataset.pending = 'true';
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      errorMessage.hidden = true;
      errorMessage.textContent = '';

      try {
        const response = await window.fetch(form.action, {
          method: 'POST',
          body: new URLSearchParams(new FormData(form)),
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        let result;
        try {
          result = await response.json();
        } catch {
          throw new Error('The server returned an invalid response. Please try again.');
        }

        if (!response.ok || result?.success !== true) {
          throw new Error(result?.message || 'Unable to update your Like. Please try again.');
        }
        if (
          typeof result.liked !== 'boolean'
          || !Number.isSafeInteger(result.likeCount)
          || result.likeCount < 0
        ) {
          throw new Error('The server returned an invalid Like status. Please try again.');
        }

        button.classList.toggle('is-liked', result.liked);
        button.setAttribute('aria-pressed', String(result.liked));
        label.textContent = result.liked ? 'Liked' : 'Like';
        count.textContent = String(result.likeCount);
        button.setAttribute(
          'aria-label',
          `${result.liked ? 'Unlike post' : 'Like post'}; ${result.likeCount} ${result.likeCount === 1 ? 'like' : 'likes'}`,
        );
      } catch (error) {
        restorePreviousState();
        errorMessage.textContent = error.message || 'Unable to update your Like. Please try again.';
        errorMessage.hidden = false;
      } finally {
        delete form.dataset.pending;
        button.disabled = previousState.wasDisabled;
        button.removeAttribute('aria-busy');
      }
    });
  });

  document.querySelectorAll('[data-post-busy-form]').forEach((form) => {
    form.addEventListener('submit', (event) => {
      const submitButton = form.querySelector('button[type="submit"]');
      if (!submitButton) return;
      submitButton.disabled = true;
      submitButton.textContent = submitButton.dataset.busyLabel || 'Saving...';
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializePublicOrganizationProfile);
} else {
  initializePublicOrganizationProfile();
}

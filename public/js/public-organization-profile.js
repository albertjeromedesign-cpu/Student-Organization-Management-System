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
  const photoSelectionStates = new WeakMap();
  const MAX_POST_PHOTOS = 5;
  const MAX_POST_IMAGE_BYTES = 5 * 1024 * 1024;
  document.querySelectorAll('[data-post-autoresize]').forEach((textarea) => {
    const resizeTextarea = () => {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.max(textarea.scrollHeight, 44)}px`;
    };
    postTextareaResizers.set(textarea, resizeTextarea);
    textarea.addEventListener('input', resizeTextarea);
    resizeTextarea();
  });

  const getPhotoSelectionState = (input) => {
    let state = photoSelectionStates.get(input);
    if (!state) {
      state = { files: [], previewUrls: [] };
      photoSelectionStates.set(input, state);
    }
    return state;
  };
  const getExistingPhotoInputs = (form) => (
    Array.from(form.querySelectorAll('[data-post-existing-image-path]'))
  );
  const updatePhotoCount = (form) => {
    const input = form.querySelector('[data-post-image-input]');
    const state = input ? getPhotoSelectionState(input) : { files: [] };
    const existingCount = getExistingPhotoInputs(form).length;
    const total = existingCount + state.files.length;
    const count = form.querySelector('[data-post-image-count]');
    const addPhotos = form.querySelector('[data-post-add-photos]');
    const existingGallery = form.querySelector('[data-post-edit-existing-gallery]');
    const preview = form.querySelector('[data-post-photo-preview]');
    if (count) count.textContent = `${total}/${MAX_POST_PHOTOS} photos`;
    if (addPhotos) addPhotos.hidden = total >= MAX_POST_PHOTOS;
    if (existingGallery) existingGallery.hidden = existingCount === 0;
    if (preview) preview.hidden = state.files.length === 0;
  };
  const showPhotoError = (form, message) => {
    const error = form.querySelector('[data-post-image-error]');
    if (!error) return;
    error.textContent = message;
    error.hidden = !message;
  };
  const setInputFiles = (input, files) => {
    if (typeof DataTransfer !== 'function') {
      throw new Error('This browser cannot add photos in multiple batches.');
    }
    const transfer = new DataTransfer();
    files.forEach((file) => transfer.items.add(file));
    input.files = transfer.files;
  };
  const releasePreviewUrls = (state) => {
    state.previewUrls.forEach((url) => window.URL?.revokeObjectURL?.(url));
    state.previewUrls = [];
  };
  const renderNewPhotoPreviews = (input) => {
    const form = input.closest('form');
    const preview = form?.querySelector('[data-post-photo-preview]');
    if (!form || !preview) return;

    const state = getPhotoSelectionState(input);
    releasePreviewUrls(state);
    preview.replaceChildren();
    state.files.forEach((file, fileIndex) => {
      const item = document.createElement('div');
      const image = document.createElement('img');
      const removeButton = document.createElement('button');
      item.className = 'organization-feed__photo-preview';
      image.alt = file.name;
      try {
        const url = window.URL.createObjectURL(file);
        state.previewUrls.push(url);
        image.src = url;
      } catch {
        image.alt = `${file.name} preview unavailable`;
      }
      removeButton.className = 'organization-feed__photo-remove';
      removeButton.type = 'button';
      removeButton.setAttribute('aria-label', `Remove ${file.name}`);
      const removeIcon = document.createElement('i');
      removeIcon.className = 'nav-icon';
      removeIcon.setAttribute('data-lucide', 'x');
      removeIcon.setAttribute('aria-hidden', 'true');
      removeButton.append(removeIcon);
      removeButton.addEventListener('click', () => {
        state.files = state.files.filter((fileValue, index) => index !== fileIndex);
        try {
          setInputFiles(input, state.files);
        } catch (error) {
          showPhotoError(form, error.message);
          return;
        }
        renderNewPhotoPreviews(input);
        updatePhotoCount(form);
      });
      item.append(image, removeButton);
      preview.append(item);
    });
    updatePhotoCount(form);
    window.OrbitLucideIcons?.initialize(preview);
  };
  const addExistingPhoto = (form, imagePath, alt) => {
    const gallery = form.querySelector('[data-post-edit-existing-gallery]');
    const inputs = form.querySelector('[data-post-edit-existing-inputs]');
    if (!gallery || !inputs) return;

    const item = document.createElement('div');
    const image = document.createElement('img');
    const removeButton = document.createElement('button');
    const pathInput = document.createElement('input');
    item.className = 'organization-feed__photo-preview';
    image.src = imagePath;
    image.alt = alt;
    removeButton.className = 'organization-feed__photo-remove';
    removeButton.type = 'button';
    removeButton.setAttribute('aria-label', `Remove ${alt}`);
    const removeIcon = document.createElement('i');
    removeIcon.className = 'nav-icon';
    removeIcon.setAttribute('data-lucide', 'x');
    removeIcon.setAttribute('aria-hidden', 'true');
    removeButton.append(removeIcon);
    pathInput.type = 'hidden';
    pathInput.name = 'existingImagePaths';
    pathInput.value = imagePath;
    pathInput.setAttribute('data-post-existing-image-path', '');
    removeButton.addEventListener('click', () => {
      item.remove();
      pathInput.remove();
      updatePhotoCount(form);
    });
    item.append(image, removeButton);
    gallery.append(item);
    inputs.append(pathInput);
    updatePhotoCount(form);
    window.OrbitLucideIcons?.initialize(item);
  };
  const resetPhotoSelection = (form) => {
    const input = form.querySelector('[data-post-image-input]');
    if (input) {
      const state = getPhotoSelectionState(input);
      releasePreviewUrls(state);
      state.files = [];
      input.value = '';
      try {
        setInputFiles(input, []);
      } catch {
        input.value = '';
      }
    }
    form.querySelector('[data-post-edit-existing-gallery]')?.replaceChildren();
    form.querySelector('[data-post-edit-existing-inputs]')?.replaceChildren();
    form.querySelector('[data-post-photo-preview]')?.replaceChildren();
    showPhotoError(form, '');
    updatePhotoCount(form);
  };
  const renderPostGallery = (post, imagePaths) => {
    const footer = post.querySelector('.organization-feed__post-footer');
    let gallery = post.querySelector('[data-post-gallery]');
    if (!imagePaths.length) {
      gallery?.remove();
      return;
    }
    if (!footer) return;
    if (!gallery) {
      gallery = document.createElement('div');
      post.insertBefore(gallery, footer);
    }
    const organizationName = post.querySelector('.organization-feed__publisher strong')?.textContent || 'the organization';
    const count = imagePaths.length;
    gallery.className = `organization-feed__gallery organization-feed__gallery--${Math.min(count, MAX_POST_PHOTOS)}`;
    gallery.setAttribute('data-post-gallery', '');
    gallery.setAttribute('aria-label', `${count} photos shared by ${organizationName}`);
    gallery.replaceChildren();
    imagePaths.forEach((imagePath, imageIndex) => {
      const item = document.createElement('div');
      const imageButton = document.createElement('button');
      const image = document.createElement('img');
      item.className = 'organization-feed__gallery-item';
      item.hidden = count === MAX_POST_PHOTOS && imageIndex === MAX_POST_PHOTOS - 1;
      imageButton.className = 'organization-feed__gallery-image';
      imageButton.type = 'button';
      imageButton.setAttribute('data-post-gallery-image', '');
      imageButton.dataset.postImagePath = imagePath;
      imageButton.dataset.postGalleryIndex = String(imageIndex);
      imageButton.setAttribute('aria-label', `View photo ${imageIndex + 1} of ${count}`);
      image.src = imagePath;
      image.alt = `${organizationName} post photo ${imageIndex + 1} of ${count}`;
      image.loading = 'lazy';
      imageButton.append(image);
      item.append(imageButton);
      if (count === MAX_POST_PHOTOS && imageIndex === MAX_POST_PHOTOS - 2) {
        const moreButton = document.createElement('button');
        moreButton.className = 'organization-feed__gallery-more';
        moreButton.type = 'button';
        moreButton.setAttribute('data-post-gallery-open-index', String(MAX_POST_PHOTOS - 1));
        moreButton.setAttribute('aria-label', `View photo ${MAX_POST_PHOTOS} of ${count}`);
        moreButton.textContent = '+1';
        item.append(moreButton);
      }
      gallery.append(item);
    });
  };
  document.addEventListener('error', (event) => {
    if (event.target?.tagName !== 'IMG') return;
    const imageButton = event.target.closest?.('[data-post-gallery-image]');
    const gallery = imageButton?.closest('[data-post-gallery]');
    const post = gallery?.closest('.organization-feed__post');
    if (!imageButton || !gallery || !post) return;

    const remainingImagePaths = Array.from(gallery.querySelectorAll('[data-post-gallery-image]'))
      .filter((button) => button !== imageButton)
      .map((button) => button.dataset.postImagePath);
    renderPostGallery(post, remainingImagePaths);
  }, true);
  const isAllowedPhoto = (file) => {
    const extension = file.name.split('.').pop()?.toLowerCase();
    const expectedMime = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
    }[extension];
    return Boolean(expectedMime && (!file.type || file.type.toLowerCase() === expectedMime));
  };
  document.querySelectorAll('[data-post-image-input]').forEach((input) => {
    const form = input.closest('form');
    if (!form) return;
    const state = getPhotoSelectionState(input);
    updatePhotoCount(form);
    input.addEventListener('change', () => {
      const pickedFiles = Array.from(input.files || []);
      const existingCount = getExistingPhotoInputs(form).length;
      const fingerprints = new Set(state.files.map((file) => (
        `${file.name}:${file.size}:${file.lastModified}`
      )));
      const errors = [];
      const newFiles = [];
      for (const file of pickedFiles) {
        if (!isAllowedPhoto(file)) {
          errors.push('Choose JPG, JPEG, PNG, or WebP images.');
        } else if (file.size > MAX_POST_IMAGE_BYTES) {
          errors.push('Each image must be 5 MB or smaller.');
        } else if (existingCount + state.files.length + newFiles.length >= MAX_POST_PHOTOS) {
          errors.push(`Posts can have up to ${MAX_POST_PHOTOS} photos.`);
        } else {
          const fingerprint = `${file.name}:${file.size}:${file.lastModified}`;
          if (!fingerprints.has(fingerprint)) {
            newFiles.push(file);
            fingerprints.add(fingerprint);
          }
        }
      }
      const previousFiles = state.files;
      state.files = [...previousFiles, ...newFiles];
      let selectionError = '';
      try {
        setInputFiles(input, state.files);
      } catch (error) {
        state.files = previousFiles;
        input.value = '';
        selectionError = error.message;
      }
      renderNewPhotoPreviews(input);
      showPhotoError(form, errors[0] || selectionError);
    });
  });

  const editDialog = document.querySelector('[data-post-edit-modal]');
  const editForm = editDialog?.querySelector('[data-post-edit-form]');
  const deleteDialog = document.querySelector('[data-post-delete-modal]');
  const deleteForm = deleteDialog?.querySelector('[data-post-delete-form]');
  const modalFocusReturns = new WeakMap();
  let editingPost = null;
  let deletingPost = null;

  const postMenus = Array.from(document.querySelectorAll('[data-post-menu]'));
  const photoViewer = document.querySelector('[data-post-photo-viewer]');
  const photoViewerImage = photoViewer?.querySelector('[data-post-photo-viewer-image]');
  const photoViewerPosition = photoViewer?.querySelector('[data-post-photo-viewer-position]');
  const photoViewerPrevious = photoViewer?.querySelector('[data-post-photo-viewer-previous]');
  const photoViewerNext = photoViewer?.querySelector('[data-post-photo-viewer-next]');
  const photoViewerClose = photoViewer?.querySelector('[data-post-photo-viewer-close]');
  let photoViewerImages = [];
  let photoViewerIndex = 0;
  let photoViewerReturnFocus = null;
  const updatePhotoViewer = () => {
    if (!photoViewerImage || !photoViewerPosition || !photoViewerImages.length) return;
    const current = photoViewerImages[photoViewerIndex];
    photoViewerImage.src = current.path;
    photoViewerImage.alt = current.alt;
    photoViewerPosition.textContent = `${photoViewerIndex + 1} of ${photoViewerImages.length}`;
    if (photoViewerPrevious) photoViewerPrevious.disabled = photoViewerIndex === 0;
    if (photoViewerNext) photoViewerNext.disabled = photoViewerIndex === photoViewerImages.length - 1;
  };
  const openPhotoViewer = (gallery, index, returnFocus) => {
    if (!photoViewer) return;
    photoViewerImages = Array.from(gallery.querySelectorAll('[data-post-gallery-image]'))
      .map((button) => ({
        path: button.dataset.postImagePath,
        alt: button.querySelector('img')?.alt || 'Organization post photo',
      }))
      .filter((image) => typeof image.path === 'string');
    if (!photoViewerImages.length) return;
    photoViewerIndex = Math.max(0, Math.min(Number(index) || 0, photoViewerImages.length - 1));
    photoViewerReturnFocus = returnFocus;
    updatePhotoViewer();
    if (!photoViewer.open) photoViewer.showModal();
    photoViewerClose?.focus();
  };
  photoViewerPrevious?.addEventListener('click', () => {
    if (photoViewerIndex > 0) {
      photoViewerIndex -= 1;
      updatePhotoViewer();
    }
  });
  photoViewerNext?.addEventListener('click', () => {
    if (photoViewerIndex < photoViewerImages.length - 1) {
      photoViewerIndex += 1;
      updatePhotoViewer();
    }
  });
  photoViewerClose?.addEventListener('click', () => photoViewer?.close());
  photoViewer?.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' && photoViewerIndex > 0) {
      event.preventDefault();
      photoViewerIndex -= 1;
      updatePhotoViewer();
    } else if (event.key === 'ArrowRight' && photoViewerIndex < photoViewerImages.length - 1) {
      event.preventDefault();
      photoViewerIndex += 1;
      updatePhotoViewer();
    }
  });
  photoViewer?.addEventListener('click', (event) => {
    if (event.target === photoViewer) photoViewer.close();
  });
  photoViewer?.addEventListener('close', () => {
    photoViewerImage?.removeAttribute('src');
    photoViewerImages = [];
    if (photoViewerReturnFocus?.isConnected) photoViewerReturnFocus.focus();
    photoViewerReturnFocus = null;
  });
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
      resetPhotoSelection(editForm);
      editForm.action = editAction.dataset.postEditUrl;
      const textarea = editForm.querySelector('[data-post-edit-content]');
      const returnFocus = menu.querySelector('[data-post-menu-trigger]');

      post.querySelectorAll('[data-post-gallery-image]').forEach((imageButton) => {
        addExistingPhoto(
          editForm,
          imageButton.dataset.postImagePath,
          imageButton.querySelector('img')?.alt || 'Organization post photo'
        );
      });
      if (textarea) textarea.value = post.querySelector('.organization-feed__content')?.textContent || '';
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
      if (dialog === editDialog && form) resetPhotoSelection(form);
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
        const imagePaths = Array.isArray(result.images)
          ? result.images
          : (typeof result.imagePath === 'string' ? [result.imagePath] : []);
        if (
          !editingPost?.isConnected
          || typeof result.content !== 'string'
          || imagePaths.length > MAX_POST_PHOTOS
          || imagePaths.some((imagePath) => (
            typeof imagePath !== 'string' || !imagePath.startsWith('/uploads/organizations/')
          ))
        ) {
          throw new Error('The server returned an invalid post update. Please try again.');
        }

        const content = editingPost.querySelector('.organization-feed__content');
        const footer = editingPost.querySelector('.organization-feed__post-footer');
        if (!content || !footer) {
          throw new Error('The post could not be updated on this page. Please refresh and try again.');
        }
        content.textContent = result.content;
        renderPostGallery(editingPost, imagePaths);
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
    const morePhotosButton = event.target.closest?.('[data-post-gallery-open-index]');
    const photoButton = event.target.closest?.('[data-post-gallery-image]');
    const galleryTrigger = morePhotosButton || photoButton;
    if (galleryTrigger) {
      const gallery = galleryTrigger.closest('[data-post-gallery]');
      const index = morePhotosButton
        ? Number(morePhotosButton.dataset.postGalleryOpenIndex)
        : Number(photoButton.dataset.postGalleryIndex);
      if (gallery) {
        event.preventDefault();
        openPhotoViewer(gallery, index, galleryTrigger);
      }
      return;
    }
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
      if (form.dataset.pending === 'true') {
        event.preventDefault();
        return;
      }
      const submitButton = form.querySelector('button[type="submit"]');
      if (!submitButton) return;
      form.dataset.pending = 'true';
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

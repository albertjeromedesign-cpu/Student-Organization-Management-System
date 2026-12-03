(function () {
  'use strict';

  var maxFileBytes = 5 * 1024 * 1024;
  var outputSizes = {
    logo: { width: 512, height: 512 },
    profile: { width: 512, height: 512 },
    cover: { width: 851, height: 315 },
  };

  function initializeForm(form) {
    var asset = form.dataset.brandingCrop;
    var dimensions = outputSizes[asset];
    var inputName = form.dataset.brandingInput || 'image';
    var input = form.querySelector('input[type="file"][name="' + inputName + '"]');
    var openButton = form.querySelector('[data-branding-open]');
    var dialog = form.querySelector('[data-branding-dialog]');
    var stage = form.querySelector('[data-branding-stage]');
    var stageImage = form.querySelector('[data-branding-stage-image]');
    var preview = form.querySelector('[data-branding-preview]');
    var zoomInput = form.querySelector('[data-branding-zoom]');
    var errorMessage = form.querySelector('[data-branding-error]');
    var errorText = errorMessage && errorMessage.querySelector('[data-alert-message]');
    var formErrorMessage = form.querySelector('[data-branding-form-error]');
    var formErrorText = formErrorMessage && formErrorMessage.querySelector('[data-alert-message]');
    var saveButton = form.querySelector('[data-branding-save]');
    if (!input || !openButton || !dialog || !stage || !stageImage || !preview || !zoomInput || !errorMessage || !errorText || !formErrorMessage || !formErrorText || !saveButton) return;

    var objectUrl = null;
    var image = null;
    var sourceMimeType = null;
    var panX = 0;
    var panY = 0;
    var scale = 1;
    var baseScale = 1;
    var stageWidth = 0;
    var stageHeight = 0;
    var dragging = false;
    var pointerId = null;
    var dragStartX = 0;
    var dragStartY = 0;
    var startPanX = 0;
    var startPanY = 0;
    var renderFrame = 0;
    var saving = false;

    function clearError() {
      errorText.textContent = '';
      errorMessage.hidden = true;
    }

    function clearFormError() {
      formErrorText.textContent = '';
      formErrorMessage.hidden = true;
    }

    function showError(message) {
      errorText.textContent = message;
      errorMessage.hidden = false;
    }

    function showFormError(message) {
      formErrorText.textContent = message;
      formErrorMessage.hidden = false;
    }

    function releaseImage() {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
      image = null;
      sourceMimeType = null;
    }

    function measureStage() {
      var bounds = stage.getBoundingClientRect();
      stageWidth = bounds.width;
      stageHeight = bounds.height;
      if (!image || !stageWidth || !stageHeight) return;
      baseScale = Math.max(stageWidth / image.naturalWidth, stageHeight / image.naturalHeight);
      scale = baseScale * Number(zoomInput.value);
      constrainPan();
      scheduleRender();
    }

    function constrainPan() {
      if (!image) return;
      var scaledWidth = image.naturalWidth * scale;
      var scaledHeight = image.naturalHeight * scale;
      panX = Math.max((stageWidth - scaledWidth) / 2, Math.min((scaledWidth - stageWidth) / 2, panX));
      panY = Math.max((stageHeight - scaledHeight) / 2, Math.min((scaledHeight - stageHeight) / 2, panY));
    }

    function renderCrop() {
      renderFrame = 0;
      if (!image || !stageWidth || !stageHeight) return;

      var scaledWidth = image.naturalWidth * scale;
      var scaledHeight = image.naturalHeight * scale;
      var imageLeft = (stageWidth - scaledWidth) / 2 + panX;
      var imageTop = (stageHeight - scaledHeight) / 2 + panY;
      var sourceX = Math.max(0, Math.min(image.naturalWidth, -imageLeft / scale));
      var sourceY = Math.max(0, Math.min(image.naturalHeight, -imageTop / scale));
      var sourceWidth = Math.min(image.naturalWidth - sourceX, stageWidth / scale);
      var sourceHeight = Math.min(image.naturalHeight - sourceY, stageHeight / scale);
      var pixelRatio = window.devicePixelRatio || 1;
      stageImage.width = Math.max(1, Math.round(stageWidth * pixelRatio));
      stageImage.height = Math.max(1, Math.round(stageHeight * pixelRatio));
      var stageContext = stageImage.getContext('2d');
      stageContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      stageContext.clearRect(0, 0, stageWidth, stageHeight);
      stageContext.fillStyle = '#191719';
      stageContext.fillRect(0, 0, stageWidth, stageHeight);
      stageContext.drawImage(
        image,
        (stageWidth - scaledWidth) / 2 + panX,
        (stageHeight - scaledHeight) / 2 + panY,
        scaledWidth,
        scaledHeight
      );
      var context = preview.getContext('2d');
      context.clearRect(0, 0, dimensions.width, dimensions.height);
      context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, dimensions.width, dimensions.height);
    }

    function scheduleRender() {
      if (!renderFrame) renderFrame = window.requestAnimationFrame(renderCrop);
    }

    function resetCrop() {
      panX = 0;
      panY = 0;
      zoomInput.value = '1';
      measureStage();
    }

    function closeDialog(discard) {
      if (dialog.open) dialog.close();
      dragging = false;
      if (discard) {
        input.value = '';
        releaseImage();
      }
      clearError();
    }

    function rejectSelectedFile(message) {
      input.value = '';
      if (dialog.open) closeDialog(true);
      else releaseImage();
      showFormError(message);
    }

    function loadSelectedFile(file) {
      clearError();
      if (!file) return;
      clearFormError();
      var supported = {
        'image/jpeg': true,
        'image/png': true,
        'image/webp': true,
      };
      var sourceExtension = file.name.toLowerCase().match(/\.(jpe?g|png|webp)$/);
      var extensionTypes = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
      var expectedType = sourceExtension && extensionTypes[sourceExtension[0]];
      if (!expectedType || (file.type && (!supported[file.type] || file.type !== expectedType))) {
        rejectSelectedFile('Choose a JPG, PNG, or WebP image.');
        return;
      }
      if (file.size > maxFileBytes) {
        rejectSelectedFile('The image must be 5 MB or smaller.');
        return;
      }

      releaseImage();
      sourceMimeType = file.type || expectedType;
      objectUrl = URL.createObjectURL(file);
      var selectedImage = new Image();
      image = selectedImage;
      selectedImage.onload = function () {
        if (image !== selectedImage) return;
        if (!selectedImage.naturalWidth || !selectedImage.naturalHeight || selectedImage.naturalWidth * selectedImage.naturalHeight > 40000000) {
          input.value = '';
          releaseImage();
          if (dialog.open) showError('The image dimensions are invalid or too large.');
          else showFormError('The image dimensions are invalid or too large.');
          return;
        }
        preview.width = dimensions.width;
        preview.height = dimensions.height;
        if (!dialog.open) dialog.showModal();
        window.requestAnimationFrame(resetCrop);
      };
      selectedImage.onerror = function () {
        if (image !== selectedImage) return;
        input.value = '';
        releaseImage();
        if (dialog.open) showError('The selected file could not be opened as an image.');
        else showFormError('The selected file could not be opened as an image.');
      };
      selectedImage.src = objectUrl;
    }

    input.addEventListener('change', function () {
      loadSelectedFile(input.files && input.files[0]);
    });

    openButton.addEventListener('click', function () {
      input.click();
    });

    zoomInput.addEventListener('input', function () {
      if (!image) return;
      scale = baseScale * Number(zoomInput.value);
      constrainPan();
      scheduleRender();
    });

    stage.addEventListener('pointerdown', function (event) {
      if (!image) return;
      dragging = true;
      pointerId = event.pointerId;
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      startPanX = panX;
      startPanY = panY;
      stage.setPointerCapture(pointerId);
      stage.classList.add('is-dragging');
      event.preventDefault();
    });

    stage.addEventListener('pointermove', function (event) {
      if (!dragging || event.pointerId !== pointerId) return;
      panX = startPanX + event.clientX - dragStartX;
      panY = startPanY + event.clientY - dragStartY;
      constrainPan();
      scheduleRender();
    });

    function stopDragging(event) {
      if (!dragging || (event && event.pointerId !== pointerId)) return;
      dragging = false;
      stage.classList.remove('is-dragging');
    }

    stage.addEventListener('pointerup', stopDragging);
    stage.addEventListener('pointercancel', stopDragging);
    stage.addEventListener('lostpointercapture', stopDragging);
    zoomInput.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeDialog(true);
    });

    form.querySelectorAll('[data-branding-cancel]').forEach(function (button) {
      button.addEventListener('click', function () {
        closeDialog(true);
      });
    });

    var changeImageButton = form.querySelector('[data-branding-change]');
    if (changeImageButton) {
      changeImageButton.addEventListener('click', function () {
        input.click();
      });
    }

    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) closeDialog(true);
    });

    dialog.addEventListener('close', function () {
      if (!saving) closeDialog(true);
    });

    window.addEventListener('resize', function () {
      if (dialog.open) measureStage();
    });

    saveButton.addEventListener('click', function () {
      if (!image || saving) return;
      saving = true;
      saveButton.disabled = true;
      clearError();

      if (renderFrame) {
        window.cancelAnimationFrame(renderFrame);
        renderFrame = 0;
      }
      renderCrop();

      function prepareUpload(blob) {
        if (!blob) {
          saving = false;
          saveButton.disabled = false;
          showError('The cropped image could not be prepared. Try adjusting the crop and saving again.');
          return;
        }
        if (blob.size > maxFileBytes) {
          saving = false;
          saveButton.disabled = false;
          showError('The cropped image is larger than 5 MB. Zoom in or choose a smaller source image.');
          return;
        }

        var outputExtension = {
          'image/jpeg': '.jpg',
          'image/png': '.png',
          'image/webp': '.webp',
        }[blob.type];
        if (!outputExtension) {
          saving = false;
          saveButton.disabled = false;
          showError('This browser could not encode the cropped image in a supported format.');
          return;
        }
        try {
          var filenamePrefix = form.dataset.brandingFilenamePrefix || 'organization-' + asset;
          var croppedFile = new File([blob], filenamePrefix + outputExtension, {
            type: blob.type,
            lastModified: Date.now(),
          });
          var transfer = new DataTransfer();
          transfer.items.add(croppedFile);
          input.files = transfer.files;
          closeDialog(false);
          form.requestSubmit();
          releaseImage();
        } catch (error) {
          saving = false;
          saveButton.disabled = false;
          showError('This browser could not prepare the cropped image for upload.');
          console.error('[organization-branding] Could not prepare the cropped image file:', error);
        }
      }

      function encode(type, quality, fallbackTypes) {
        preview.toBlob(function (blob) {
          if (blob && blob.size <= maxFileBytes) {
            prepareUpload(blob);
            return;
          }
          if (fallbackTypes.length) {
            encode(fallbackTypes[0], 0.9, fallbackTypes.slice(1));
            return;
          }
          if (blob) {
            saving = false;
            saveButton.disabled = false;
            showError('The cropped image is larger than 5 MB. Choose a smaller source image.');
            return;
          }
          saving = false;
          saveButton.disabled = false;
          showError('The cropped image could not be prepared. Try adjusting the crop and saving again.');
        }, type, quality);
      }

      var sourceType = sourceMimeType;
      var fallbacks = ['image/webp', 'image/jpeg'].filter(function (type, index, types) {
        return type !== sourceType && types.indexOf(type) === index;
      });
      try {
        encode(sourceType, 0.92, fallbacks);
      } catch (error) {
        saving = false;
        saveButton.disabled = false;
        showError('The cropped image could not be prepared. Try another image or browser.');
        console.error('[organization-branding] Could not encode the cropped image:', error);
      }
    });
  }

  document.querySelectorAll('[data-branding-crop]').forEach(initializeForm);
})();

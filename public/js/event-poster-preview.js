document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[id$="-poster-input"]').forEach((input) => {
    const form = input.closest('form');
    const preview = form?.querySelector('[id$="-poster-preview"]');
    const error = form?.querySelector('[id$="-poster-error"]');
    if (!preview || !error) return;

    let previewUrl = null;
    const maximumBytes = 5 * 1024 * 1024;
    const supportedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

    function showError(message) {
      error.textContent = message;
      input.value = '';
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = null;
      preview.src = preview.dataset.currentSrc;
      preview.alt = preview.dataset.currentSrc.includes('event-poster-placeholder')
        ? 'Event poster placeholder'
        : 'Current event poster';
    }

    input.addEventListener('change', () => {
      error.textContent = '';
      const file = input.files && input.files[0];
      if (!file) return;
      if (!supportedTypes.has(file.type)) {
        showError('Choose a JPG, JPEG, PNG, or WebP image.');
        return;
      }
      if (file.size > maximumBytes) {
        showError('The event poster must be 5 MB or smaller.');
        return;
      }

      const nextUrl = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        if (image.naturalWidth <= image.naturalHeight || Math.abs(image.naturalWidth / image.naturalHeight - 16 / 9) > 0.02) {
          URL.revokeObjectURL(nextUrl);
          showError('The event poster must use a landscape 16:9 aspect ratio.');
          return;
        }
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = nextUrl;
        preview.src = previewUrl;
        preview.alt = `Preview of ${file.name}`;
      };
      image.onerror = () => {
        URL.revokeObjectURL(nextUrl);
        showError('The selected file is not a valid image.');
      };
      image.src = nextUrl;
    });
  });
});

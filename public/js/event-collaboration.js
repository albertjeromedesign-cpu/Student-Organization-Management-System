(function () {
  'use strict';

  document.querySelectorAll('[data-event-collaboration]').forEach(function (field) {
    var search = field.querySelector('[data-event-collaborator-search]');
    var options = field.querySelectorAll('[data-event-collaboration-option]');
    var selected = field.querySelector('[data-event-collaboration-selected]');

    function syncChip(option) {
      var checkbox = option.querySelector('input[type="checkbox"]');
      var existing = selected.querySelector('[data-remove-event-collaborator="' + checkbox.value + '"]');
      if (checkbox.checked && !existing) {
        var chip = document.createElement('span');
        chip.className = 'event-collaboration-chip';
        chip.setAttribute('data-event-collaboration-chip', '');
        var logo = option.querySelector('img');
        if (logo) {
          var chipLogo = logo.cloneNode(true);
          chip.appendChild(chipLogo);
        }
        var name = document.createElement('span');
        name.textContent = option.querySelector('span').textContent;
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.setAttribute('data-remove-event-collaborator', checkbox.value);
        remove.setAttribute('aria-label', 'Remove ' + name.textContent);
        var icon = document.createElement('i');
        icon.className = 'nav-icon';
        icon.setAttribute('data-lucide', 'x');
        icon.setAttribute('aria-hidden', 'true');
        icon.setAttribute('focusable', 'false');
        remove.appendChild(icon);
        chip.appendChild(name);
        chip.appendChild(remove);
        selected.appendChild(chip);
      } else if (!checkbox.checked && existing) {
        existing.closest('[data-event-collaboration-chip]').remove();
      }
    }

    if (search) {
      search.addEventListener('input', function () {
        var term = search.value.trim().toLowerCase();
        options.forEach(function (option) {
          option.hidden = term && option.dataset.organizationName.indexOf(term) === -1;
        });
      });
    }

    options.forEach(function (option) {
      var checkbox = option.querySelector('input[type="checkbox"]');
      checkbox.addEventListener('change', function () {
        syncChip(option);
      });
    });

    selected.addEventListener('click', function (event) {
      var remove = event.target.closest('[data-remove-event-collaborator]');
      if (!remove) return;
      var checkbox = field.querySelector('input[name="collaboratorOrganizationIds"][value="' + remove.dataset.removeEventCollaborator + '"]');
      if (checkbox) checkbox.checked = false;
      remove.closest('[data-event-collaboration-chip]').remove();
    });
  });
})();

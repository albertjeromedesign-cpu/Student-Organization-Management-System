(function () {
  'use strict';

  /* ---------- Cross-tab logout and restored-page protection ---------- */
  var logoutStorageKey = 'cspc-orbit:logout';

  window.addEventListener('storage', function (event) {
    if (event.key === logoutStorageKey && event.newValue && document.querySelector('form[action="/logout"]')) {
      window.location.replace('/login?logged_out=1');
    }
  });

  window.addEventListener('pageshow', function (event) {
    if (event.persisted && document.querySelector('form[action="/logout"]')) {
      window.location.reload();
    }
  });

  if (new URLSearchParams(window.location.search).get('logged_out') === '1') {
    try {
      window.localStorage.setItem(logoutStorageKey, String(Date.now()));
    } catch (error) {
      console.warn('[auth] Could not notify other tabs about logout:', error);
    }
  }

  document.querySelectorAll('[data-organization-avatar]').forEach(function (image) {
    function showFallback() {
      image.hidden = true;
      var fallback = image.parentElement.querySelector('.site-nav__organization-avatar-fallback');
      if (fallback) fallback.hidden = false;
    }

    image.addEventListener('error', showFallback, { once: true });
    if (image.complete && image.naturalWidth === 0) showFallback();
  });

  document.querySelectorAll('[data-profile-photo-image]').forEach(function (image) {
    function showFallback() {
      image.hidden = true;
      var fallback = image.parentElement.querySelector('[data-profile-photo-initials], [data-profile-photo-fallback]');
      if (fallback) fallback.hidden = false;
    }

    image.addEventListener('error', showFallback, { once: true });
    if (!image.hidden && image.complete && image.naturalWidth === 0) showFallback();
  });

  var header = document.querySelector('.site-header');
  var toggle = document.querySelector('.nav-toggle');
  var nav = document.getElementById('site-nav');
  if (header && toggle && nav) {
    // Marks the header as script-enhanced so CSS can collapse the mobile menu.
    header.classList.add('is-enhanced');

    if (header.classList.contains('site-header--landing')) {
      var landingScrollFrame = 0;
      var landingScrollDelay = 0;

      function updateLandingHeader() {
        landingScrollFrame = 0;

        if (window.scrollY > 24) {
          if (!header.classList.contains('is-scrolled') && !landingScrollDelay) {
            landingScrollDelay = window.setTimeout(function () {
              landingScrollDelay = 0;
              if (window.scrollY > 24) header.classList.add('is-scrolled');
            }, 125);
          }
          return;
        }

        if (landingScrollDelay) {
          window.clearTimeout(landingScrollDelay);
          landingScrollDelay = 0;
        }
        header.classList.remove('is-scrolled');
      }

      function scheduleLandingHeaderUpdate() {
        if (!landingScrollFrame) {
          landingScrollFrame = window.requestAnimationFrame(updateLandingHeader);
        }
      }

      window.addEventListener('scroll', scheduleLandingHeaderUpdate, { passive: true });
      window.addEventListener('pageshow', scheduleLandingHeaderUpdate);
      updateLandingHeader();
    }

    /* ---------- Mobile menu ---------- */
    function setMenu(open) {
      nav.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      header.classList.toggle('is-menu-open', open);
    }

    function closeDropdowns(except) {
      header.querySelectorAll('details[open]').forEach(function (menu) {
        if (menu !== except) menu.open = false;
      });
    }

    toggle.addEventListener('click', function () {
      setMenu(toggle.getAttribute('aria-expanded') !== 'true');
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        var openMenu = header.querySelector('details[open]');
        if (openMenu) {
          var menuTrigger = openMenu.querySelector('summary');
          closeDropdowns();
          if (menuTrigger) menuTrigger.focus();
        } else if (toggle.getAttribute('aria-expanded') === 'true') {
          setMenu(false);
          toggle.focus();
        }
      }
    });

    header.addEventListener('click', function (event) {
      var trigger = event.target.closest('summary');
      if (trigger && trigger.parentElement.matches('details')) {
        var currentMenu = trigger.parentElement;
        if (!currentMenu.open) closeDropdowns(currentMenu);
      }
    });

    nav.addEventListener('click', function (event) {
      if (event.target.closest('a')) setMenu(false);
    });

    document.addEventListener('click', function (event) {
      if (!event.target.closest('.site-header')) setMenu(false);
      if (!event.target.closest('.site-header details')) closeDropdowns();
    });

    var desktopNavigation = window.matchMedia('(min-width: 1281px)');
    desktopNavigation.addEventListener('change', function (event) {
      if (event.matches) setMenu(false);
    });
  }

  /* ---------- Live unread notification count ---------- */
  var notificationLink = document.querySelector('[data-unread-count-url]');
  var notificationBadge = notificationLink && notificationLink.querySelector('[data-notification-badge]');
  if (notificationLink && notificationBadge && notificationLink.dataset.notificationsUrl) {
    function refreshUnreadCount() {
      fetch(notificationLink.dataset.notificationsUrl, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      })
        .then(function (response) {
          if (!response.ok) throw new Error('Recent notifications request failed.');
          return response.json();
        })
        .then(function (data) {
          var count = Number(data.unreadCount);
          if (!Number.isInteger(count) || count < 0 || !Array.isArray(data.notifications)) {
            throw new Error('Recent notifications response was invalid.');
          }

          notificationBadge.textContent = String(count);
          notificationBadge.hidden = count === 0;
          notificationLink.setAttribute(
            'aria-label',
            count > 0 ? 'Notifications, ' + count + ' unread' : 'Notifications'
          );
          renderRecentNotifications(data.notifications, count, notificationLink.dataset.csrfToken || '');
          var refreshError = document.querySelector('[data-notification-error]');
          if (refreshError) refreshError.hidden = true;
        })
        .catch(function (error) {
          console.error('[notifications] Could not refresh recent notifications:', error);
          var refreshError = document.querySelector('[data-notification-error]');
          if (refreshError) refreshError.hidden = false;
        });
    }

    function renderRecentNotifications(notifications, unreadCount, csrfToken) {
        var list = document.querySelector('[data-notification-list]');
        var emptyMessage = document.querySelector('[data-notification-empty]');
        var markAllButton = document.querySelector('[data-mark-all-button]');
        if (!list || !emptyMessage || !markAllButton) return;

        markAllButton.hidden = unreadCount === 0;
        emptyMessage.hidden = notifications.length > 0;
        list.replaceChildren();

        notifications.forEach(function (notification) {
          var item = document.createElement('li');
          item.className = 'notification-menu__item' + (notification.read_at ? '' : ' is-unread');

          var openForm = document.createElement('form');
          openForm.action = '/notifications/' + encodeURIComponent(notification.id) + '/open';
          openForm.method = 'POST';
          var openToken = document.createElement('input');
          openToken.type = 'hidden';
          openToken.name = '_csrf';
          openToken.value = csrfToken;
          var openButton = document.createElement('button');
          openButton.className = 'notification-menu__open';
          openButton.type = 'submit';
          var title = document.createElement('span');
          title.className = 'notification-menu__title';
          title.textContent = notification.title;
          var message = document.createElement('span');
          message.className = 'notification-menu__message';
          message.textContent = notification.message;
          var time = document.createElement('time');
          time.className = 'notification-menu__time';
          var createdAt = new Date(notification.created_at);
          if (!Number.isNaN(createdAt.getTime())) {
            time.dateTime = createdAt.toISOString();
            time.textContent = createdAt.toLocaleString();
          }
          openButton.append(title, message, time);
          openForm.append(openToken, openButton);
          item.append(openForm);

          if (!notification.read_at) {
            var readForm = document.createElement('form');
            readForm.action = '/notifications/' + encodeURIComponent(notification.id) + '/read';
            readForm.method = 'POST';
            readForm.className = 'notification-menu__read-form';
            var readToken = document.createElement('input');
            readToken.type = 'hidden';
            readToken.name = '_csrf';
            readToken.value = csrfToken;
            var readButton = document.createElement('button');
            readButton.className = 'notification-menu__action';
            readButton.type = 'submit';
            readButton.setAttribute('aria-label', 'Mark ' + notification.title + ' as read');
            readButton.textContent = 'Mark read';
            readForm.append(readToken, readButton);
            item.append(readForm);
          }

          list.append(item);
        });
    }

    refreshUnreadCount();
    window.setInterval(refreshUnreadCount, 15000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshUnreadCount();
    });
    window.addEventListener('pageshow', refreshUnreadCount);

    var notificationMenu = notificationLink.closest('.notification-menu');
    document.addEventListener('click', function (event) {
      if (notificationMenu && !notificationMenu.contains(event.target)) notificationMenu.open = false;
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && notificationMenu && notificationMenu.open) {
        notificationMenu.open = false;
        notificationLink.focus();
      }
    });
  }

  /* ---------- Active section in the navigation (landing page only) ---------- */
  if (!header || !toggle || !nav) return;
  var homeLink = nav.querySelector('[data-nav="home"]');
  var sectionLinks = {
    about: nav.querySelector('[data-nav="about"]'),
    'how-it-works': nav.querySelector('[data-nav="how-it-works"]'),
  };
  var onHome = window.location.pathname === '/';
  if (!onHome || !('IntersectionObserver' in window)) return;

  var sections = ['about', 'how-it-works']
    .map(function (id) { return document.getElementById(id); })
    .filter(Boolean);

  function highlight(activeId) {
    if (homeLink) {
      homeLink.classList.toggle('is-active', activeId === null);
      if (activeId === null) homeLink.setAttribute('aria-current', 'page');
      else homeLink.removeAttribute('aria-current');
    }

    Object.keys(sectionLinks).forEach(function (id) {
      var link = sectionLinks[id];
      if (!link) return;
      link.classList.toggle('is-active', id === activeId);
      if (id === activeId) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }

  var visible = {};
  var observer = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        visible[entry.target.id] = entry.isIntersecting;
      });
      var current = sections.filter(function (section) { return visible[section.id]; })[0];
      highlight(current ? current.id : null);
    },
    { rootMargin: '-30% 0px -55% 0px' }
  );

  sections.forEach(function (section) { observer.observe(section); });
})();

(function () {
  'use strict';

  if (window.OrbitAlerts) return;

  var ALERT_SELECTOR = '.flash, [data-dismissible-alert]';
  var timers = new WeakMap();
  var enhancedAlerts = new WeakSet();

  function isElement(node) {
    return node && node.nodeType === 1;
  }

  function isDismissibleAlert(element) {
    return isElement(element)
      && (element.matches('.flash') || element.hasAttribute('data-dismissible-alert'));
  }

  function getSeverity(element) {
    if (element.classList.contains('flash--success') || element.classList.contains('form-alert--success')) {
      return 'success';
    }
    if (element.classList.contains('flash--error') || element.classList.contains('form-alert--danger')) {
      return 'error';
    }
    if (element.classList.contains('flash--warning') || element.classList.contains('form-alert--warning')) {
      return 'warning';
    }
    if (element.classList.contains('flash--info') || element.classList.contains('form-alert--info')) {
      return 'info';
    }
    return 'notification';
  }

  function clearTimer(alert) {
    var timer = timers.get(alert);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    timers.delete(alert);
  }

  function containsFocus(alert) {
    return document.activeElement
      && typeof alert.contains === 'function'
      && alert.contains(document.activeElement);
  }

  function scheduleSuccessDismissal(alert) {
    var isSuccess = alert.classList.contains('flash--success')
      || alert.classList.contains('form-alert--success');
    if (!isSuccess || alert.hidden || alert.isConnected === false || containsFocus(alert)) {
      clearTimer(alert);
      return;
    }
    if (timers.has(alert)) return;

    var timer = window.setTimeout(function () {
      timers.delete(alert);
      if (alert.isConnected === false || alert.hidden || containsFocus(alert)) return;
      alert.hidden = true;
    }, 5000);
    timers.set(alert, timer);
  }

  function ensureDismissButton(alert) {
    var button = alert.querySelector('[data-alert-dismiss]');
    if (button) return;

    button = document.createElement('button');
    button.type = 'button';
    button.className = 'alert-dismiss';
    button.setAttribute('data-alert-dismiss', '');
    button.setAttribute('data-alert-dismiss-generated', '');
    button.setAttribute('aria-label', 'Dismiss ' + getSeverity(alert) + ' message');

    var icon = document.createElement('span');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '\u00d7';
    button.appendChild(icon);
    alert.appendChild(button);
  }

  function enhance(alert) {
    if (!isDismissibleAlert(alert)) return;
    ensureDismissButton(alert);
    enhancedAlerts.add(alert);

    if (alert.hidden) {
      clearTimer(alert);
      return;
    }

    scheduleSuccessDismissal(alert);
  }

  function removeGeneratedDismissButton(alert) {
    var button = alert.querySelector('[data-alert-dismiss-generated]');
    if (button) button.remove();
    enhancedAlerts.delete(alert);
  }

  function cleanup(alert) {
    clearTimer(alert);
    if (enhancedAlerts.has(alert)) removeGeneratedDismissButton(alert);
  }

  function visitAlerts(node, callback) {
    if (!isElement(node)) return;
    if (isDismissibleAlert(node)) callback(node);
    node.querySelectorAll(ALERT_SELECTOR).forEach(callback);
  }

  function dismiss(alert) {
    clearTimer(alert);
    alert.hidden = true;
  }

  function closestAlert(target) {
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest(ALERT_SELECTOR);
  }

  window.OrbitAlerts = {
    dismiss: dismiss,
    enhance: enhance,
  };

  document.addEventListener('click', function (event) {
    if (!event.target || typeof event.target.closest !== 'function') return;
    var button = event.target.closest('[data-alert-dismiss]');
    var alert = button && closestAlert(button);
    if (!alert) return;
    event.preventDefault();
    dismiss(alert);
  });

  document.addEventListener('focusin', function (event) {
    var alert = closestAlert(event.target);
    if (alert) clearTimer(alert);
  });

  document.addEventListener('focusout', function (event) {
    var alert = closestAlert(event.target);
    if (!alert) return;
    window.setTimeout(function () {
      enhance(alert);
    }, 0);
  });

  document.querySelectorAll(ALERT_SELECTOR).forEach(enhance);

  var observer = new MutationObserver(function (records) {
    records.forEach(function (record) {
      if (record.type === 'attributes') {
        if (isDismissibleAlert(record.target)) {
          enhance(record.target);
        } else {
          cleanup(record.target);
        }
        return;
      }

      record.removedNodes.forEach(function (node) {
        visitAlerts(node, cleanup);
      });
      record.addedNodes.forEach(function (node) {
        visitAlerts(node, enhance);
      });
    });
  });

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-dismissible-alert', 'hidden'],
    childList: true,
    subtree: true,
  });
})();

function attendanceRequestBody(form) {
  return new URLSearchParams(new FormData(form)).toString();
}

function showAttendanceFeedback(form, message) {
  let feedback = form.parentElement.querySelector('[data-attendance-feedback]');
  if (!feedback) {
    feedback = document.createElement('p');
    feedback.className = 'form-error';
    feedback.setAttribute('role', 'alert');
    feedback.dataset.attendanceFeedback = '';
    form.parentElement.append(feedback);
  }
  feedback.textContent = message;
}

async function submitAttendanceAction(form, { reload = false, onSuccess = null } = {}) {
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    const response = await fetch(form.action, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: attendanceRequestBody(form),
      credentials: 'same-origin',
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The attendance action could not be completed.');
    if (typeof onSuccess === 'function') onSuccess(result);
    if (reload) window.location.reload();
  } catch (error) {
    showAttendanceFeedback(form, error.message || 'The attendance action could not be completed.');
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

function showGeneratedAttendanceQr(form, dataUrl) {
  const panel = form.closest('.event-attendance-panel');
  const existingFigure = panel.querySelector('.event-attendance-qr');
  const figure = existingFigure || document.createElement('figure');
  figure.className = 'event-attendance-qr';
  let image = figure.querySelector('img');
  if (!image) {
    image = document.createElement('img');
    image.alt = 'Attendance check-in QR code';
    figure.append(image);
  }
  image.src = dataUrl;
  let caption = figure.querySelector('figcaption');
  if (!caption) {
    caption = document.createElement('figcaption');
    figure.append(caption);
  }
  caption.textContent = 'Students can scan this code with their phone camera or the built-in scanner.';
  if (!existingFigure) {
    const insertionPoint = form.closest('.event-attendance-session-actions') || form;
    insertionPoint.parentElement.insertBefore(figure, insertionPoint);
  }
  const button = form.querySelector('button[type="submit"]');
  if (button) button.textContent = 'Regenerate QR code';
  const note = panel.querySelector('.workspace-note');
  if (note) note.remove();
}

document.querySelectorAll('[data-attendance-session-action]').forEach((form) => {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitAttendanceAction(form, { reload: true });
  });
});

document.querySelectorAll('[data-attendance-qr-form]').forEach((form) => {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitAttendanceAction(form, {
      onSuccess: (result) => showGeneratedAttendanceQr(form, result.dataUrl),
    });
  });
});

const liveLog = document.querySelector('[data-attendance-live-log][data-live-logs-url]');
if (liveLog) {
  let lastId = liveLog.dataset.lastId || '0';
  let timer = null;
  let stopped = false;

  const appendLog = (log) => {
    if ([...liveLog.querySelectorAll('[data-attendance-log-id]')]
      .some((item) => item.dataset.attendanceLogId === String(log.id))) return;
    const emptyMessage = liveLog.querySelector('[data-attendance-log-empty]');
    if (emptyMessage) emptyMessage.remove();

    const item = document.createElement('li');
    item.dataset.attendanceLogId = log.id;
    const identity = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = log.studentName || 'Former account';
    const studentId = document.createElement('span');
    studentId.textContent = log.studentId || 'No student ID';
    identity.append(name, studentId);
    const department = document.createElement('span');
    department.textContent = log.department || 'Department not provided';
    const time = document.createElement('time');
    time.textContent = log.checkedInAt
      ? new Date(log.checkedInAt).toLocaleTimeString()
      : 'Time unavailable';
    item.append(identity, department, time);
    liveLog.append(item);
    while (liveLog.children.length > 50) liveLog.firstElementChild.remove();
  };

  const schedulePoll = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(poll, document.hidden ? 10000 : 5000);
  };

  const poll = async () => {
    if (stopped) return;
    if (document.hidden) {
      schedulePoll();
      return;
    }
    try {
      const url = new URL(liveLog.dataset.liveLogsUrl, window.location.origin);
      url.searchParams.set('sinceId', lastId);
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403 || response.status === 404) stopped = true;
        throw new Error('Live attendance updates are temporarily unavailable.');
      }
      const result = await response.json();
      result.logs.forEach(appendLog);
      lastId = result.lastId || lastId;
      liveLog.dataset.lastId = lastId;
    } catch (error) {
      console.error('[event-attendance] Could not refresh the live check-in log.', error);
    }
    schedulePoll();
  };

  document.addEventListener('visibilitychange', schedulePoll);
  window.addEventListener('pagehide', () => {
    stopped = true;
    clearTimeout(timer);
  }, { once: true });
  schedulePoll();
}

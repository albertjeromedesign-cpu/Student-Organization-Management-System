import { BrowserQRCodeReader } from '@zxing/browser';

const openScannerButton = document.querySelector('[data-open-attendance-scanner]');
const scannerDialog = document.querySelector('[data-attendance-scanner-dialog]');
const closeScannerButton = document.querySelector('[data-close-attendance-scanner]');
const scannerVideo = document.querySelector('[data-attendance-scanner-video]');
const pageMessage = document.querySelector('[data-attendance-scanner-message]');
const dialogMessage = document.querySelector('[data-attendance-scanner-dialog-message]');

if (openScannerButton && scannerDialog && scannerVideo && dialogMessage) {
  const reader = new BrowserQRCodeReader();
  let controls = null;
  let navigating = false;

  const setMessage = (message) => {
    dialogMessage.textContent = message;
    if (pageMessage) pageMessage.textContent = message;
  };

  const stopScanner = () => {
    if (controls) controls.stop();
    controls = null;
    scannerVideo.srcObject?.getTracks().forEach((track) => track.stop());
    scannerVideo.srcObject = null;
  };

  const checkInPathFromText = (text) => {
    try {
      const url = new URL(text, window.location.origin);
      const match = url.pathname.match(/^\/student\/attendance\/check-in\/([A-Za-z0-9_-]{43})\/?$/);
      if (url.origin !== window.location.origin || !match) return null;
      return `/student/attendance/check-in/${match[1]}`;
    } catch {
      return null;
    }
  };

  openScannerButton.addEventListener('click', async () => {
    if (!window.isSecureContext && window.location.hostname !== 'localhost') {
      setMessage('Camera scanning requires a secure HTTPS connection.');
      return;
    }
    if (typeof scannerDialog.showModal !== 'function') {
      setMessage('This browser does not support the attendance camera dialog.');
      return;
    }
    navigating = false;
    scannerDialog.showModal();
    setMessage('Starting camera. Point it at the organizer’s attendance QR code.');
    try {
      const activeControls = await reader.decodeFromVideoDevice(undefined, scannerVideo, (result) => {
        if (!result || navigating) return;
        const path = checkInPathFromText(result.getText());
        if (!path) {
          setMessage('That QR code is not an attendance check-in code for this site.');
          return;
        }
        navigating = true;
        stopScanner();
        scannerDialog.close();
        window.location.assign(path);
      });
      if (!scannerDialog.open || navigating) {
        activeControls.stop();
        return;
      }
      controls = activeControls;
    } catch (error) {
      stopScanner();
      setMessage(error?.name === 'NotAllowedError'
        ? 'Camera access was denied. Allow camera access and try again.'
        : 'No usable camera was found. You can scan the QR code with your phone camera instead.');
    }
  });

  closeScannerButton?.addEventListener('click', () => scannerDialog.close());
  scannerDialog.addEventListener('close', stopScanner);
  window.addEventListener('pagehide', stopScanner, { once: true });
}

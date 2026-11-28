import { createElement } from "react";
import { createRoot } from "react-dom/client";
import Lanyard from "../components/Lanyard.jsx";

const host = document.querySelector("[data-profile-lanyard-host]");

if (host) {
  const mountNode = host.querySelector("[data-profile-lanyard-root]");
  if (!mountNode) throw new Error("Campus ID lanyard mount is missing.");
  const form = document.querySelector("#student-profile-form");
  const photoButton = host.querySelector("[data-profile-badge-photo-button]");
  const photoPicker = document.querySelector("[data-profile-badge-photo-input]");
  const photoStatus = document.querySelector("[data-profile-badge-photo-status]");
  const badgeCanvas = document.createElement("canvas");
  const badgeContext = badgeCanvas.getContext("2d");
  const fontFamily = getComputedStyle(document.body).fontFamily || "Arial, sans-serif";
  const fields = {
    firstName: form?.elements.namedItem("firstName"),
    middleName: form?.elements.namedItem("middleName"),
    lastName: form?.elements.namedItem("lastName"),
    studentId: form?.elements.namedItem("studentId"),
    email: document.querySelector("#email"),
    department: document.querySelector("#collegeDepartment, #collegeDepartmentId"),
  };
  const colors = getComputedStyle(host);
  const brandColor = colors.getPropertyValue("--color-brand").trim() || "#274f9e";
  let photoImage = null;
  let photoObjectUrl = null;
  let badgeRevision = 0;
  let lanyardRoot;

  badgeCanvas.width = 1024;
  badgeCanvas.height = 1440;

  const renderLanyard = () => {
    if (!lanyardRoot) return;
    lanyardRoot.render(createElement(Lanyard, {
      frontImage: badgeCanvas,
      frontImageVersion: badgeRevision,
      backImage: host.dataset.backImage,
      imageFit: "cover",
      cardColor: "#ffffff",
      orientation: "portrait",
      finish: "glossy",
      cornerRadius: 0.3,
      size: 0.82,
      anchor: "center",
      strapLength: 0.36,
      strapColor: "#111111",
      strapWidth: 0.72,
      metal: "silver",
      gravity: 1,
      damping: 0.5,
      elasticity: 0.5,
      breeze: 0,
      interactive: true,
      intro: false,
      className: "student-profile-card__lanyard-canvas",
      photoButton,
    }));
  };

  const roundedRect = (context, x, y, width, height, radius) => {
    const r = Math.min(radius, width / 2, height / 2);
    context.beginPath();
    context.moveTo(x + r, y);
    context.arcTo(x + width, y, x + width, y + height, r);
    context.arcTo(x + width, y + height, x, y + height, r);
    context.arcTo(x, y + height, x, y, r);
    context.arcTo(x, y, x + width, y, r);
    context.closePath();
  };

  const fitText = (text, x, y, maxWidth, initialSize, minSize, weight, color) => {
    let size = initialSize;
    badgeContext.fillStyle = color;
    do {
      badgeContext.font = `${weight} ${size}px ${fontFamily}`;
      if (badgeContext.measureText(text).width <= maxWidth || size <= minSize) break;
      size -= 2;
    } while (size > minSize);
    badgeContext.fillText(text, x, y, maxWidth);
  };

  const drawPhoto = (x, y, width, height, firstName, lastName) => {
    roundedRect(badgeContext, x, y, width, height, 24);
    badgeContext.save();
    badgeContext.clip();
    badgeContext.fillStyle = "#eef0f4";
    badgeContext.fillRect(x, y, width, height);

    if (photoImage?.complete && photoImage.naturalWidth > 0) {
      const scale = Math.max(width / photoImage.naturalWidth, height / photoImage.naturalHeight);
      const drawnWidth = photoImage.naturalWidth * scale;
      const drawnHeight = photoImage.naturalHeight * scale;
      badgeContext.drawImage(
        photoImage,
        x + (width - drawnWidth) / 2,
        y + (height - drawnHeight) / 2,
        drawnWidth,
        drawnHeight,
      );
    } else {
      const initials = `${firstName.trim().charAt(0)}${lastName.trim().charAt(0)}`.toUpperCase() || "OR";
      badgeContext.fillStyle = "#dce3ee";
      badgeContext.beginPath();
      badgeContext.arc(x + width / 2, y + height / 2, 112, 0, Math.PI * 2);
      badgeContext.fill();
      badgeContext.textAlign = "center";
      badgeContext.textBaseline = "middle";
      badgeContext.font = `600 108px ${fontFamily}`;
      badgeContext.fillStyle = brandColor;
      badgeContext.fillText(initials, x + width / 2, y + height / 2);
      badgeContext.textAlign = "left";
      badgeContext.textBaseline = "alphabetic";
    }

    badgeContext.restore();
    roundedRect(badgeContext, x, y, width, height, 24);
    badgeContext.strokeStyle = "#d9dee8";
    badgeContext.lineWidth = 3;
    badgeContext.stroke();
  };

  const renderBadge = () => {
    if (!badgeContext) return;

    const firstName = fields.firstName?.value?.trim() || "";
    const middleName = fields.middleName?.value?.trim() || "";
    const lastName = fields.lastName?.value?.trim() || "";
    const fullName = [firstName, middleName, lastName].filter(Boolean).join(" ") || "Student name";
    const studentId = fields.studentId?.value?.trim() || "Not provided";
    const email = fields.email?.value?.trim() || "";
    const selectedDepartment = fields.department?.selectedOptions?.[0];
    const department = (selectedDepartment?.value
      ? selectedDepartment.textContent?.trim()
      : fields.department?.value?.trim())
      || "College Department Not Assigned";
    const surfaceColor = document.documentElement.dataset.theme === "dark" ? "#111827" : "#f7f8fa";
    const primaryText = document.documentElement.dataset.theme === "dark" ? "#f8fafc" : "#182230";
    const mutedText = document.documentElement.dataset.theme === "dark" ? "#c4cad4" : "#667085";

    badgeContext.clearRect(0, 0, badgeCanvas.width, badgeCanvas.height);
    badgeContext.fillStyle = "#ffffff";
    badgeContext.fillRect(0, 0, badgeCanvas.width, badgeCanvas.height);

    badgeContext.fillStyle = brandColor;
    badgeContext.fillRect(0, 0, badgeCanvas.width, 190);
    badgeContext.font = `700 47px ${fontFamily}`;
    badgeContext.fillStyle = "#ffffff";
    badgeContext.fillText("CSPC ORBIT", 76, 91);
    badgeContext.font = `500 25px ${fontFamily}`;
    badgeContext.fillText("CAMPUS IDENTIFICATION", 78, 137);

    drawPhoto(200, 246, 624, 570, firstName, lastName);

    badgeContext.fillStyle = surfaceColor;
    badgeContext.fillRect(0, 854, badgeCanvas.width, 586);
    badgeContext.fillStyle = "#e3e7ed";
    badgeContext.fillRect(76, 854, 872, 2);

    badgeContext.font = `600 21px ${fontFamily}`;
    badgeContext.fillStyle = mutedText;
    badgeContext.fillText("STUDENT NAME", 78, 924);
    fitText(fullName, 78, 986, 868, 42, 24, 650, primaryText);

    badgeContext.font = `600 21px ${fontFamily}`;
    badgeContext.fillStyle = mutedText;
    badgeContext.fillText("COLLEGE DEPARTMENT", 78, 1060);
    fitText(department, 78, 1113, 868, 31, 20, 550, primaryText);

    badgeContext.font = `600 20px ${fontFamily}`;
    badgeContext.fillStyle = mutedText;
    badgeContext.fillText("STUDENT ID", 78, 1196);
    fitText(studentId, 78, 1241, 868, 28, 20, 600, primaryText);
    if (email) {
      badgeContext.font = `400 19px ${fontFamily}`;
      badgeContext.fillStyle = mutedText;
      badgeContext.fillText(email, 78, 1314, 868);
    }

    badgeRevision += 1;
    renderLanyard();
  };

  const initialPhotoUrl = host.dataset.profilePhotoUrl;
  if (initialPhotoUrl) {
    photoImage = new Image();
    photoImage.crossOrigin = "anonymous";
    photoImage.onload = renderBadge;
    photoImage.onerror = renderBadge;
    photoImage.src = initialPhotoUrl;
  }

  renderBadge();

  [fields.firstName, fields.middleName, fields.lastName, fields.studentId, fields.department]
    .filter(Boolean)
    .forEach((field) => {
      field.addEventListener("input", renderBadge);
      field.addEventListener("change", renderBadge);
    });

  photoButton?.addEventListener("pointerdown", (event) => event.stopPropagation());
  photoButton?.addEventListener("click", (event) => {
    event.stopPropagation();
    photoPicker?.click();
  });

  photoPicker?.addEventListener("change", () => {
    const file = photoPicker.files?.[0];
    if (!file) return;

    const acceptedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
    const acceptedExtension = /\.(png|jpe?g|webp)$/i.test(file.name);
    if ((file.type && !acceptedTypes.has(file.type)) || (!file.type && !acceptedExtension)) {
      if (photoStatus) photoStatus.textContent = "Choose a PNG, JPG, or WebP image.";
      photoPicker.value = "";
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const candidate = new Image();
    candidate.onload = () => {
      if (photoObjectUrl) URL.revokeObjectURL(photoObjectUrl);
      photoObjectUrl = objectUrl;
      photoImage = candidate;
      if (photoStatus) photoStatus.textContent = "Campus ID photo updated for this preview.";
      renderBadge();
    };
    candidate.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      if (photoStatus) photoStatus.textContent = "The selected image could not be loaded.";
    };
    candidate.src = objectUrl;
  });

  window.addEventListener("pagehide", () => {
    lanyardRoot?.unmount();
    if (photoObjectUrl) URL.revokeObjectURL(photoObjectUrl);
  }, { once: true });

  lanyardRoot = createRoot(mountNode);
  renderLanyard();
}

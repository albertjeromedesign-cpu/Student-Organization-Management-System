import mountLanyard from "../components/Lanyard.jsx";

document.querySelectorAll("[data-profile-lanyard-root]").forEach((element) => {
  const avatar = document.querySelector("[data-profile-photo-image]");
  const frontImage = () =>
    avatar && !avatar.hidden && avatar.getAttribute("src")
      ? avatar.src
      : element.dataset.fallbackImage;
  const lanyard = mountLanyard(element, {
    frontImage: frontImage(),
    backImage: element.dataset.backImage,
    imageFit: "cover",
    cardColor: "#ffffff",
    orientation: "portrait",
    finish: "glossy",
    cornerRadius: 0.3,
    size: 0.6,
    anchor: "center",
    strapLength: 0.5,
    strapColor: "#111111",
    strapWidth: 0.65,
    metal: "silver",
    gravity: 1,
    damping: 0.5,
    elasticity: 0.5,
    breeze: 0.5,
    interactive: true,
    intro: true,
  });

  if (typeof MutationObserver === "function") {
    const observer = new MutationObserver(() =>
      lanyard.update({ frontImage: frontImage() }),
    );
    if (avatar) {
      observer.observe(avatar, {
        attributes: true,
        attributeFilter: ["src", "hidden"],
      });
    }
  }
});

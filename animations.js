// Seul l’indicateur de navigation suit le défilement. Le contenu reste visible sans JavaScript.
const links = [...document.querySelectorAll(".site-header a[href^='#']:not(.brand)")];
const sections = links.map((link) => document.querySelector(link.hash));
let currentLink = links[0];
let pending = false;

function markCurrentSection() {
  pending = false;
  const limit = header.offsetHeight + Math.min(window.innerHeight * .25, 140);
  const index = sections.findLastIndex((section) => section.getBoundingClientRect().top <= limit);
  const next = links[Math.max(index, 0)];
  if (next === currentLink) return;
  currentLink.removeAttribute("aria-current");
  next.setAttribute("aria-current", "location");
  currentLink = next;
}

function scheduleUpdate() {
  if (!pending) {
    pending = true;
    requestAnimationFrame(markCurrentSection);
  }
}
window.addEventListener("scroll", scheduleUpdate, { passive: true });
window.addEventListener("resize", scheduleUpdate);
document.addEventListener("toggle", scheduleUpdate, true);
scheduleUpdate();

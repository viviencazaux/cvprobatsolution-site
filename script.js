const header = document.querySelector("[data-header]");
const nav = document.querySelector("[data-nav]");
const navToggle = document.querySelector("[data-nav-toggle]");
const menuLabel = navToggle.querySelector(".sr-only");
const form = document.querySelector("[data-contact-form]");
const formNote = document.querySelector("[data-form-note]");

document.querySelector("[data-year]").textContent = new Date().getFullYear();

function setMenu(open) {
  nav.classList.toggle("is-open", open);
  navToggle.setAttribute("aria-expanded", String(open));
  menuLabel.textContent = open ? "Fermer le menu" : "Ouvrir le menu";
}

navToggle.hidden = false;
navToggle.addEventListener("click", () => setMenu(!nav.classList.contains("is-open")));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("is-open")) {
    setMenu(false);
    navToggle.focus();
  }
});
function closeOutside(event) {
  if (nav.classList.contains("is-open") && !navToggle.contains(event.target) &&
      (!nav.contains(event.target) || event.target.closest("a"))) {
    setMenu(false);
  }
}
document.addEventListener("click", closeOutside);
document.addEventListener("focusin", (event) => {
  if (!nav.contains(event.target)) closeOutside(event);
});
window.matchMedia("(max-width: 980px)").addEventListener("change", () => setMenu(false));

// Le site prépare un brouillon local. Aucun champ ne doit partir en requête HTTP.
for (const name of ["name", "message"]) {
  const input = form.elements.namedItem(name);
  input.addEventListener("input", () => {
    const blank = input.value && !input.value.trim();
    input.setCustomValidity(blank ? "Veuillez renseigner ce champ." : "");
  });
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const field = (key) => String(data.get(key) || "").trim();
  const subject = field("subject");
  const body = [
    `Nom / société : ${field("name")}`,
    `Email : ${field("email")}`,
    field("phone") && `Téléphone : ${field("phone")}`,
    `Type de demande : ${subject}`,
    field("location") && `Localisation du projet : ${field("location")}`,
    "Message :",
    field("message"),
  ].filter(Boolean).join("\r\n");

  const mailSubject = encodeURIComponent(`Demande de contact - ${subject}`);
  window.location.href = `mailto:vivien.cazaux@cvprobatsolution.fr?subject=${mailSubject}&body=${encodeURIComponent(body)}`;
  formNote.textContent = "Envoyez le brouillon depuis votre messagerie. Si elle ne s’ouvre pas, écrivez à vivien.cazaux@cvprobatsolution.fr.";
});
form.hidden = false;

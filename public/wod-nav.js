
(() => {
  const links = [
    ["Home", "/"],
    ["About", "/about"],
    ["Sermons", "/sermons"],
    ["Events", "/events"],
    ["Bookshop", "/bookshop"],
    ["Ministries", "/ministries"],
    ["Leadership", "/leadership"],
    ["Contact", "/contact"]
  ];

  function init() {
    document.querySelector("#navbar")?.remove();
    document.querySelector("#mobileMenu")?.remove();
    document.querySelector(".zn")?.remove();

    const current = location.pathname.replace(/\/$/, "") || "/";
    const linkHTML = links.map(([name, url]) =>
      `<a href="${url}" ${current === url ? 'aria-current="page"' : ""}>${name}</a>`
    ).join("");

    const header = document.createElement("header");
    header.className = "zn";
    header.setAttribute("role", "banner");
    header.innerHTML = `
      <a class="zn-pill zn-brand" href="/" aria-label="World of Discipline home">
        <span class="zn-logo"><img src="/logo.jpg" alt="World of Discipline logo"></span>
        <span class="zn-name">World of Discipline</span>
      </a>
      <div class="zn-mid">
        <button class="zn-pill zn-menu" type="button"
          aria-expanded="false" aria-controls="znPanel" aria-label="Open menu">
          <span class="zn-ham" aria-hidden="true"><i></i><i></i></span>
          Menu
        </button>
        <nav class="zn-panel" id="znPanel" aria-label="Primary">
          ${linkHTML}
          <a class="zn-panel-cta" href="/contact">Join WOD</a>
        </nav>
      </div>
      <a class="zn-pill zn-cta" href="/contact">
        <span class="zn-full">Join Us</span><span class="zn-short">Join</span>
      </a>`;

    document.body.prepend(header);

    const menu = header.querySelector(".zn-menu");
    const panel = header.querySelector(".zn-panel");

    function closeMenu() {
      header.classList.remove("menu-open");
      menu.setAttribute("aria-expanded", "false");
      menu.setAttribute("aria-label", "Open menu");
    }

    menu.addEventListener("click", () => {
      const open = header.classList.toggle("menu-open");
      menu.setAttribute("aria-expanded", String(open));
      menu.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    });

    panel.querySelectorAll("a").forEach(a => a.addEventListener("click", closeMenu));

    document.addEventListener("click", e => {
      if (!header.contains(e.target)) closeMenu();
    });

    document.addEventListener("keydown", e => {
      if (e.key === "Escape") closeMenu();
    });

    let previous = false;
    function updateScroll() {
      const scrolled = window.scrollY > 60;
      if (scrolled !== previous) {
        header.classList.toggle("scrolled", scrolled);
        previous = scrolled;
      }
    }
    window.addEventListener("scroll", updateScroll, {passive:true});
    updateScroll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

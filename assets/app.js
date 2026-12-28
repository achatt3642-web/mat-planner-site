(function () {
  var header = document.getElementById("site-header");
  var toggle = document.getElementById("nav-toggle");
  var nav = document.getElementById("primary-nav");

  if (header) {
    var onScroll = function () {
      header.classList.toggle("is-scrolled", window.scrollY > 8);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  if (toggle && nav && header) {
    toggle.addEventListener("click", function () {
      var open = !header.classList.contains("is-open");
      header.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    });

    nav.querySelectorAll("a").forEach(function (link) {
      link.addEventListener("click", function () {
        if (window.matchMedia("(max-width: 900px)").matches) {
          header.classList.remove("is-open");
          toggle.setAttribute("aria-expanded", "false");
          toggle.setAttribute("aria-label", "Open menu");
        }
      });
    });

    document.addEventListener("click", function (e) {
      if (!header.classList.contains("is-open")) return;
      if (header.contains(e.target)) return;
      header.classList.remove("is-open");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", "Open menu");
    });
  }

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && toggle && header && header.classList.contains("is-open")) {
      toggle.click();
      toggle.focus();
    }
  });

  var tabs = document.querySelector(".app-tabs");
  if (tabs) tabs.addEventListener("keydown", function (event) {
    var items = Array.from(tabs.querySelectorAll("[role=tab]"));
    var i = items.indexOf(event.target);
    if (i < 0 || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "ArrowRight") i = (i + 1) % items.length;
    else if (event.key === "ArrowLeft") i = (i + items.length - 1) % items.length;
    else if (event.key === "Home") i = 0;
    else if (event.key === "End") i = items.length - 1;
    else return;
    event.preventDefault();
    items[i].focus();
    items[i].click();
  });
})();

// Mobile menu + footer year. No framework, no build step.
document.addEventListener("DOMContentLoaded", () => {
  const btn = document.querySelector("[data-menu-toggle]");
  const menu = document.querySelector("[data-mobile-menu]");
  if (btn && menu) {
    btn.addEventListener("click", () => {
      const open = menu.classList.toggle("open");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) document.querySelector(".site-header")?.classList.remove("is-hidden");
    });
  }

  // Smart header (all breakpoints): hide on scroll down, reveal on scroll up
  // so navigation is one flick away. Stays pinned while the mobile menu or a
  // desktop dropdown is open, or while keyboard focus is inside it.
  // Deliberately no :hover pin: on desktop the pointer often rests over the
  // header while wheel-scrolling (and :hover can stick on touch), which would
  // block hide-on-scroll-down. A hidden header is off-screen anyway, so hover
  // can't re-reveal it — the check only served to prevent hiding.
  // Transform-only in CSS, so no layout shift.
  const header = document.querySelector(".site-header");
  if (header) {
    let lastY = window.scrollY;
    let ticking = false;
    const HIDE_AFTER = 140; // don't hide until the hero has had its moment
    const TOLERANCE = 8; // ignore tiny jitter / trackpad noise
    const sync = () => {
      ticking = false;
      const y = window.scrollY;
      const engaged =
        (menu && menu.classList.contains("open")) ||
        header.querySelector(".nav-links .open") ||
        header.contains(document.activeElement);
      if (engaged || y <= HIDE_AFTER) {
        header.classList.remove("is-hidden");
      } else if (y > lastY + TOLERANCE) {
        header.classList.add("is-hidden");
      } else if (y < lastY - TOLERANCE) {
        header.classList.remove("is-hidden");
      }
      lastY = y;
    };
    window.addEventListener("scroll", () => {
      if (!ticking) { requestAnimationFrame(sync); ticking = true; }
    }, { passive: true });
  }
  document.querySelectorAll("[data-year]").forEach((el) => {
    el.textContent = new Date().getFullYear();
  });

  // Transcript "back" links preserve the archive list state: when arriving
  // from /sermons or /podcast with a query string (?q=&...&page=), point the
  // back link at that exact URL so the reader returns to the same list.
  try {
    const back = document.querySelector("a.transcript-back");
    if (back && document.referrer) {
      const r = new URL(document.referrer, window.location.origin);
      const sameOrigin = r.origin === window.location.origin;
      const fromArchive = ["/sermons", "/sermons.html", "/podcast", "/podcast.html"]
        .includes(r.pathname);
      if (sameOrigin && fromArchive && r.search) {
        back.setAttribute("href", r.pathname.replace(/\.html$/, "") + r.search);
      }
    }
  } catch (e) { /* keep the default back-link href */ }

  // Tap/click support for nav dropdowns (touch laptops, and backup for hover).
  // First tap opens the menu; second tap follows the link.
  document.querySelectorAll(".nav-links > li.has-menu > a").forEach((link) => {
    link.addEventListener("click", (e) => {
      const item = link.parentElement;
      if (!item.classList.contains("open")) {
        e.preventDefault();
        document.querySelectorAll(".nav-links > li.has-menu.open").forEach((o) => {
          if (o !== item) o.classList.remove("open");
        });
        item.classList.add("open");
      }
    });
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".nav-links > li.has-menu")) {
      document.querySelectorAll(".nav-links > li.has-menu.open").forEach((o) => o.classList.remove("open"));
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".nav-links > li.has-menu.open").forEach((o) => o.classList.remove("open"));
    }
  });

  // Hero background parallax in the style of the reference site's Squarespace
  // image-effect-parallax (vertical drift across the viewport traversal,
  // image outrunning the text), dialed up to clearly-visible strength.
  // Skipped for reduced-motion users.
  const heroImgs = Array.from(document.querySelectorAll(".hero-bg img"));
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (heroImgs.length && !reduceMotion) {
    let ticking = false;
    const update = () => {
      const vh = window.innerHeight;
      heroImgs.forEach((img) => {
        const hero = img.closest("section");
        if (!hero) return;
        const r = hero.getBoundingClientRect();
        if (r.bottom > 0 && r.top < vh) {
          const progress = Math.min(Math.max((vh - r.top) / (vh + r.height), 0), 1);
          img.style.transform = `scale(1.4) translateY(${((0.5 - progress) * 36).toFixed(2)}%)`;
        }
      });
      ticking = false;
    };
    window.addEventListener("scroll", () => {
      if (!ticking) { requestAnimationFrame(update); ticking = true; }
    }, { passive: true });
    update();
  }
});

// Site-wide announcement banner (dismissible for the current page view).
// GET /api/banner -> { banner: { text, link, image } | null }. On null,
// non-200, or network failure render nothing (no layout shift, no logging).
// Dismissal is in-memory only: any reload or navigation fetches fresh and
// shows the banner again.
// Synchronous skeleton (runs at script eval, not DOMContentLoaded): script.js
// loads at end of body, so document.body already exists. The hidden
// placeholder reserves the banner's space pre-paint; on fetch resolve it is
// hydrated in place, and on null/error it is removed entirely.
// Offset the sticky header below the sticky banner: header CSS uses
// `top: var(--banner-h, 0px)`. Synced while a live banner exists, reset to
// 0px when dismissed or when no banner renders.
if (typeof document !== "undefined" && document.body && !document.querySelector(".site-banner")) {
  const skeleton = document.createElement("div");
  skeleton.className = "site-banner is-loading";
  skeleton.setAttribute("aria-hidden", "true");
  document.body.prepend(skeleton);
}
const syncBannerHeight = () => {
  const bar = document.querySelector(".site-banner:not(.is-loading)");
  document.documentElement.style.setProperty("--banner-h", bar ? bar.offsetHeight + "px" : "0px");
};
window.addEventListener("resize", () => {
  if (document.querySelector(".site-banner:not(.is-loading)")) syncBannerHeight();
});
document.addEventListener("DOMContentLoaded", () => {
  const load = async () => {
    const dropSkeleton = () => {
      document.querySelector(".site-banner.is-loading")?.remove();
      document.documentElement.style.setProperty("--banner-h", "0px");
    };
    try {
      const res = await fetch("/api/banner", { headers: { Accept: "application/json" } });
      if (!res.ok) { dropSkeleton(); return; }
      const data = await res.json().catch(() => null);
      const banner = data && data.banner;
      if (!banner || !banner.text) { dropSkeleton(); return; }
      if (document.querySelector(".site-banner:not(.is-loading)")) return;
      const text = String(banner.text).trim();
      if (!text) { dropSkeleton(); return; }
      const link = typeof banner.link === "string" && banner.link.trim()
        ? banner.link.trim()
        : "";
      let bar = document.querySelector(".site-banner.is-loading");
      let isNew = false;
      if (!bar) {
        bar = document.createElement("div");
        isNew = true;
      }
      bar.className = "site-banner";
      bar.setAttribute("role", "region");
      bar.setAttribute("aria-label", "Announcement");
      bar.removeAttribute("aria-hidden");
      bar.textContent = "";
      const clickable = link ? document.createElement("a") : document.createElement("span");
      clickable.className = "site-banner-link";
      if (link) clickable.setAttribute("href", link);
      if (typeof banner.image === "string" && banner.image.trim()) {
        const img = document.createElement("img");
        img.className = "site-banner-img";
        img.src = banner.image.trim();
        img.alt = "";
        img.loading = "lazy";
        clickable.appendChild(img);
      }
      const span = document.createElement("span");
      span.className = "site-banner-text";
      span.textContent = text;
      span.title = text;
      clickable.appendChild(span);
      bar.appendChild(clickable);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "site-banner-dismiss";
      btn.setAttribute("aria-label", "Dismiss announcement");
      btn.textContent = "\u00D7";
      btn.addEventListener("click", () => {
        bar.remove();
        document.documentElement.style.setProperty("--banner-h", "0px");
      });
      bar.appendChild(btn);
      if (isNew) document.body.prepend(bar);
      syncBannerHeight();
    } catch (e) { dropSkeleton(); }
  };
  load();
});

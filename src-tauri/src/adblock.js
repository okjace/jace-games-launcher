// The overlay browser's ad blocker (runs in every page before the page's own scripts).
// 1. Stops scripts, frames, images and requests going to known ad and tracking networks.
// 2. Hides common ad boxes.
// 3. Skips YouTube ads.
(() => {
  if (window.__jglAdblock) return;
  window.__jglAdblock = true;
  const AD = [
    "doubleclick.net", "googlesyndication.com", "googleadservices.com", "googletagservices.com", "adservice.google.com",
    "google-analytics.com", "googletagmanager.com", "adnxs.com", "adsrvr.org", "advertising.com", "taboola.com",
    "outbrain.com", "criteo.com", "criteo.net", "pubmatic.com", "rubiconproject.com", "openx.net", "casalemedia.com",
    "amazon-adsystem.com", "scorecardresearch.com", "quantserve.com", "moatads.com", "adform.net", "smartadserver.com",
    "yieldmo.com", "sharethrough.com", "teads.tv", "media.net", "zedo.com", "popads.net", "propellerads.com",
    "adcash.com", "exoclick.com", "juicyads.com", "mgid.com", "revcontent.com", "bidswitch.net", "3lift.com",
    "indexww.com", "lijit.com", "sovrn.com", "gumgum.com", "adsafeprotected.com", "doubleverify.com", "hotjar.com",
    "adsterra.com", "popcash.net", "onclickads.net", "adskeeper.com", "33across.com", "contextweb.com", "spotxchange.com",
  ];
  const isAd = (u) => {
    try {
      const h = new URL(u, location.href).hostname;
      return AD.some((d) => h === d || h.endsWith("." + d));
    } catch {
      return false;
    }
  };
  // Requests from scripts.
  const f = window.fetch;
  if (f) window.fetch = function (input, init) {
    const u = typeof input === "string" ? input : input && input.url;
    if (u && isAd(u)) return Promise.reject(new TypeError("Blocked"));
    return f.apply(this, arguments);
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    if (u && isAd(String(u))) {
      this.__jglBlocked = true;
    }
    return open.apply(this, arguments);
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this.__jglBlocked) return;
    return send.apply(this, arguments);
  };
  if (navigator.sendBeacon) {
    const b = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (u, d) => (isAd(String(u)) ? true : b(u, d));
  }
  // Scripts, frames and images added to the page.
  const blocked = (n) => n && n.nodeType === 1 && /^(SCRIPT|IFRAME|IMG|LINK)$/.test(n.tagName) && isAd(n.src || n.href || "");
  for (const name of ["appendChild", "insertBefore", "replaceChild"]) {
    const orig = Node.prototype[name];
    Node.prototype[name] = function (n) {
      if (blocked(n)) return n;
      return orig.apply(this, arguments);
    };
  }
  for (const [proto, attr] of [[HTMLScriptElement.prototype, "src"], [HTMLIFrameElement.prototype, "src"]]) {
    const d = Object.getOwnPropertyDescriptor(proto, attr);
    if (d && d.set) Object.defineProperty(proto, attr, { ...d, set(v) { if (isAd(String(v))) return; d.set.call(this, v); } });
  }
  // Ad boxes.
  const css = `
    ins.adsbygoogle, .adsbygoogle, [id^="google_ads_"], [id^="div-gpt-ad"], [data-ad-slot], [data-ad-unit],
    iframe[src*="doubleclick.net"], iframe[src*="googlesyndication"], .ad-banner, .ad-container, .ad-slot,
    .advertisement, .sponsored-ad, #ad-banner, .taboola, [id^="taboola-"], .OUTBRAIN, .trc_related_container,
    ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer, ytd-display-ad-renderer,
    ytd-banner-promo-renderer, #masthead-ad, .ytp-ad-overlay-container, ytd-player-legacy-desktop-watch-ads-renderer
    { display: none !important; }`;
  const addCss = () => {
    if (document.getElementById("jgl-adblock")) return;
    const s = document.createElement("style");
    s.id = "jgl-adblock";
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  };
  if (document.documentElement) addCss();
  document.addEventListener("DOMContentLoaded", addCss);
  // YouTube: skip video ads.
  if (/(^|\.)youtube\.com$/.test(location.hostname)) {
    setInterval(() => {
      const player = document.querySelector(".html5-video-player");
      const skip = document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern");
      if (skip) skip.click();
      if (player && player.classList.contains("ad-showing")) {
        const v = player.querySelector("video");
        if (v && isFinite(v.duration) && v.duration > 0) {
          v.muted = true;
          v.currentTime = v.duration;
        }
      }
    }, 300);
  }
})();

/* Albahrany Group — shared behaviour
   - Each language has its own address: Arabic at the original URLs, English under /en/, Kurdish under /ku/.
     The page arrives already in its language; nothing is swapped in the browser.
   - The language menu links to the same page in the other languages; the choice is remembered in
     localStorage ("ab-lang": "ar", "en" or "ku") and the small script at the top of <head> uses it.
   - Buttons and links that ask for a study or a quotation open the request form in a dialog
     (assets/request-form.js, loaded on first use); without JavaScript they lead to the contact page. */
(function () {
  var root = document.documentElement;
  var KEY = 'ab-lang';
  var current = root.lang === 'en' ? 'en' : (root.lang === 'ckb' ? 'ku' : 'ar');

  function each(sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }
  window.AB_LANG = function () { return current; };

  /* ---------- language menu ---------- */
  var langBtn = document.getElementById('langBtn');
  var langMenu = document.getElementById('langMenu');
  each('[data-set-lang]', function (a) {
    if (a.getAttribute('data-set-lang') === current) a.setAttribute('aria-current', 'true');
  });
  function setLangMenu(open) {
    if (!langBtn || !langMenu) return;
    langBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    langMenu.classList.toggle('is-open', open);
  }
  if (langBtn && langMenu) {
    langBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = langBtn.getAttribute('aria-expanded') !== 'true';
      setLangMenu(open);
      if (open) { var a = langMenu.querySelector('[aria-current="true"]') || langMenu.querySelector('a'); if (a) a.focus(); }
    });
    langMenu.addEventListener('click', function (e) {
      var a = e.target.closest('[data-set-lang]');
      if (!a) return;
      try { localStorage.setItem(KEY, a.getAttribute('data-set-lang')); } catch (er) {}
      if (a.getAttribute('data-set-lang') === current) { e.preventDefault(); setLangMenu(false); langBtn.focus(); }
    });
    langMenu.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      var items = Array.prototype.slice.call(langMenu.querySelectorAll('a'));
      var i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    });
    langMenu.addEventListener('focusout', function (e) { if (!langMenu.parentNode.contains(e.relatedTarget)) setLangMenu(false); });
    document.addEventListener('click', function (e) { if (!e.target.closest('.lang')) setLangMenu(false); });
  }

  /* ---------- mobile menu ---------- */
  var menuBtn = document.getElementById('menuBtn');
  var nav = document.getElementById('siteNav');
  var header = document.getElementById('siteHeader');
  var MENU = { ar: ['فتح القائمة', 'إغلاق القائمة'], en: ['Open menu', 'Close menu'], ku: ['کردنەوەی لیست', 'داخستنی لیست'] };

  function syncMenuLabel() {
    if (!menuBtn) return;
    var open = menuBtn.getAttribute('aria-expanded') === 'true';
    menuBtn.setAttribute('aria-label', MENU[current][open ? 1 : 0]);
  }
  function setMenu(open) {
    if (!menuBtn || !nav) return;
    if (open && header) nav.style.setProperty('--nav-top', header.getBoundingClientRect().bottom + 'px');
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    nav.classList.toggle('is-open', open);
    document.body.classList.toggle('nav-open', open);
    syncMenuLabel();
  }
  if (menuBtn && nav) {
    menuBtn.addEventListener('click', function () { setMenu(menuBtn.getAttribute('aria-expanded') !== 'true'); });
    nav.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
    window.addEventListener('resize', function () { if (window.innerWidth >= 1280) setMenu(false); });
  }

  /* ---------- "specialist services" disclosure ---------- */
  var moreBtn = document.querySelector('.nav-more-btn');
  var morePanel = moreBtn && document.getElementById(moreBtn.getAttribute('aria-controls'));
  function setMore(open) {
    if (!moreBtn || !morePanel) return;
    moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    morePanel.classList.toggle('is-open', open);
  }
  if (moreBtn && morePanel) {
    moreBtn.addEventListener('click', function (e) { e.stopPropagation(); setMore(moreBtn.getAttribute('aria-expanded') !== 'true'); });
    document.addEventListener('click', function (e) {
      if (window.innerWidth >= 1280 && !e.target.closest('.nav-more')) setMore(false);
    });
    morePanel.addEventListener('focusout', function (e) {
      if (window.innerWidth >= 1280 && !morePanel.parentNode.contains(e.relatedTarget)) setMore(false);
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (langBtn && langBtn.getAttribute('aria-expanded') === 'true') { setLangMenu(false); langBtn.focus(); return; }
    if (moreBtn && moreBtn.getAttribute('aria-expanded') === 'true') { setMore(false); moreBtn.focus(); return; }
    if (menuBtn && menuBtn.getAttribute('aria-expanded') === 'true') { setMenu(false); menuBtn.focus(); }
  });

  /* ---------- header shadow ---------- */
  var scrolled = null;
  function onScroll() {
    var s = window.scrollY > 40;
    if (header && s !== scrolled) { header.classList.toggle('is-scrolled', s); scrolled = s; }
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---------- reveal on scroll (CSS does nothing without .js or with reduced motion) ---------- */
  // repeated content blocks fade in as a group; only those below the first screen, so nothing visible flickers
  each('main .items, main .benefits, main .gallery, main .partners, main .steps, main .spec-list, main .checklist, main .layers', function (el) {
    if (!el.closest('.reveal, .reveal-stagger') && el.getBoundingClientRect().top > window.innerHeight) el.classList.add('reveal-stagger');
  });
  var revealEls = document.querySelectorAll('.reveal, .reveal-stagger, .chain');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    Array.prototype.forEach.call(revealEls, function (el) { io.observe(el); });
  } else {
    Array.prototype.forEach.call(revealEls, function (el) { el.classList.add('is-in'); });
  }

  /* ---------- "on this page" links follow the reader ---------- */
  var tocLinks = document.querySelectorAll('.toc a[href^="#"]');
  if (tocLinks.length && 'IntersectionObserver' in window) {
    var byId = {};
    Array.prototype.forEach.call(tocLinks, function (a) { byId[a.getAttribute('href').slice(1)] = a; });
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        Array.prototype.forEach.call(tocLinks, function (a) { a.removeAttribute('aria-current'); });
        var a = byId[en.target.id];
        if (a) {
          a.setAttribute('aria-current', 'true');
          var ul = a.closest('ul');
          if (ul && ul.scrollWidth > ul.clientWidth) {
            var li = a.parentNode;
            ul.scrollTo({ left: li.offsetLeft - (ul.clientWidth - li.offsetWidth) / 2, behavior: 'smooth' });
          }
        }
      });
    }, { rootMargin: '-35% 0px -60% 0px' });
    Object.keys(byId).forEach(function (id) { var s = document.getElementById(id); if (s) spy.observe(s); });
  }

  /* ---------- project filter ---------- */
  var filterBtns = document.querySelectorAll('.filter-btn');
  var rows = document.querySelectorAll('[data-sector]');
  var status = document.getElementById('filterStatus');
  function updateStatus() {
    if (!status) return;
    var n = 0;
    Array.prototype.forEach.call(rows, function (r) { if (!r.hidden) n++; });
    status.textContent = {
      ar: 'عرض ' + n + ' من ' + rows.length + ' مشروعاً',
      en: 'Showing ' + n + ' of ' + rows.length + ' projects',
      ku: 'پیشاندانی ' + n + ' لە ' + rows.length + ' پڕۆژە'
    }[current];
  }
  Array.prototype.forEach.call(filterBtns, function (b) {
    b.addEventListener('click', function () {
      var cat = b.getAttribute('data-filter');
      Array.prototype.forEach.call(filterBtns, function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      Array.prototype.forEach.call(rows, function (r) { r.hidden = !(cat === 'all' || r.getAttribute('data-sector') === cat); });
      updateStatus();
    });
  });

  /* ---------- small things ---------- */
  each('.year', function (el) { el.textContent = String(new Date().getFullYear()); });

  // older homepage anchors that now live on other pages
  var moved = { '#process': 'about.html#process', '#products': 'central-cooling.html#products', '#why': '#together' };
  if (document.body.classList.contains('page-home') && moved[location.hash]) location.replace(moved[location.hash]);

  /* ---------- request form: one dialog for every "request" link ---------- */
  var formLoading = null;
  function loadForm() {
    if (window.AB_REQUEST) return Promise.resolve(true);
    if (formLoading) return formLoading;
    var v = (document.querySelector('script[src*="assets/site.js"]') || {}).src;
    var q = v && v.indexOf('?') > -1 ? v.slice(v.indexOf('?')) : '';
    function add(src) {
      return new Promise(function (resolve, reject) {
        var s = document.createElement('script'); s.src = '/assets/' + src + q; s.onload = resolve; s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    formLoading = (window.ALBAHRANY_FORM ? Promise.resolve() : add('form-config.js'))
      .then(function () { return add('request-form.js'); })
      .then(function () { return !!window.AB_REQUEST; }, function () { formLoading = null; return false; });
    return formLoading;
  }
  function isRequestLink(a) {
    if (!a || a.hasAttribute('data-nav') || a.closest('.crumbs, .footer-col')) return false;
    var href = a.getAttribute('href') || '';
    return /(^|\/)contact\.html(#.*)?$/.test(href.split('?')[0]);
  }
  if (!document.querySelector('main [data-request-root]') && document.getElementById('requestTpl') && window.HTMLDialogElement) {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target.closest('a');
      if (!isRequestLink(a)) return;
      e.preventDefault();
      var key = a.getAttribute('data-service') || document.body.getAttribute('data-service') || '';
      loadForm().then(function (ok) {
        if (!ok || !window.AB_REQUEST.open(key, a)) location.href = a.href;
      });
    });
    // start loading on intent, so the dialog opens without a wait
    var warm = function (e) { var a = e.target.closest && e.target.closest('a'); if (isRequestLink(a)) loadForm(); };
    document.addEventListener('pointerover', warm, { passive: true });
    document.addEventListener('focusin', warm);
    document.addEventListener('touchstart', warm, { passive: true });
  }

  /* ---------- start ---------- */
  syncMenuLabel();
  updateStatus();
})();

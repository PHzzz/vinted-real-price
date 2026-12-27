// ==UserScript==
// @name         Vinted Real Price
// @name:it      Vinted Real Price – prezzo reale con spedizione
// @namespace    https://github.com/r-carissimi
// @version      1.3.0
// @description  Shows the price you'll actually pay on Vinted (item + buyer protection fee + cheapest shipping) and adds a "Real price" sort option.
// @description:it Mostra il prezzo che pagherai davvero su Vinted (articolo + commissione + spedizione più economica) e aggiunge l'ordinamento per prezzo reale.
// @author       r-carissimi
// @license      MIT
// @homepageURL  https://github.com/r-carissimi/vinted-real-price
// @supportURL   https://github.com/r-carissimi/vinted-real-price/issues
// @match        https://www.vinted.at/*
// @match        https://www.vinted.be/*
// @match        https://www.vinted.co.uk/*
// @match        https://www.vinted.com/*
// @match        https://www.vinted.cz/*
// @match        https://www.vinted.de/*
// @match        https://www.vinted.dk/*
// @match        https://www.vinted.ee/*
// @match        https://www.vinted.es/*
// @match        https://www.vinted.fi/*
// @match        https://www.vinted.fr/*
// @match        https://www.vinted.gr/*
// @match        https://www.vinted.hr/*
// @match        https://www.vinted.hu/*
// @match        https://www.vinted.ie/*
// @match        https://www.vinted.it/*
// @match        https://www.vinted.lt/*
// @match        https://www.vinted.lu/*
// @match        https://www.vinted.lv/*
// @match        https://www.vinted.nl/*
// @match        https://www.vinted.pl/*
// @match        https://www.vinted.pt/*
// @match        https://www.vinted.ro/*
// @match        https://www.vinted.se/*
// @match        https://www.vinted.si/*
// @match        https://www.vinted.sk/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------

  // www.vinted.it -> https://api.edge.vinted.it (same pattern on every Vinted domain)
  const API_BASE = 'https://api.edge.' + location.hostname.replace(/^www\./, '');
  const CONCURRENCY = 6;
  // Vinted's 429 says nothing about when to come back. Measured in December 2026, the limit is
  // 60 calls per clock minute, so a wait never runs past the start of the next one. MARGIN
  // allows for a PC clock that is slightly fast.
  const LIMIT_WINDOW_MS = 60 * 1000;
  const LIMIT_RESET_MARGIN_MS = 1000;
  // Until then, and in case the limit changes or the PC clock is off, the wait doubles with
  // every further 429, from BASE up to MAX.
  const BACKOFF_BASE_MS = 1000;
  const BACKOFF_MAX_MS = 10 * 1000;
  // This many calls in a row must get through before the backoff is eased by one step.
  const RECOVERY_CALLS = 5;
  // After any other error, how long a listing is left alone before a scan may retry it.
  const ERROR_COOLDOWN_MS = 30 * 1000;
  // Short loads (a single item page) finish before the progress bar would show up.
  const PROGRESS_SHOW_DELAY_MS = 300;
  const PROGRESS_HIDE_DELAY_MS = 600;
  const CACHE_TTL_MS = 30 * 60 * 1000;
  // Bump when the shape of cached data changes, so stale entries are ignored.
  const CACHE_PREFIX = 'vrp:v1:';
  const UNKNOWN_ORDER = 999999999;
  const SORT_VALUE = 'vrp_real_price';

  // Catalog cards: product-item-id-123--breakdown. Lists on item pages: other_user_items-123--breakdown
  // (the seller's other items) and similar_items-123--breakdown. Home feed: feed-item--breakdown (id only in the link).
  const ITEM_TESTID_RE = /^(?:product-item-id|other_user_items|similar_items)-(\d+)--breakdown$/;
  const ITEM_HREF_RE = /\/items\/(\d+)/;
  const ITEM_PAGE_RE = /^\/items\/(\d+)/;

  const SEL = {
    price: '[data-testid="total-combined-price"]',
    feeLabel: '[data-testid="service-fee-included-title"]',
    sidebar: '[data-testid="item-sidebar-price-container"]',
    gridItem: '[data-testid="grid-item"]',
    breakdown: '[data-testid$="--breakdown"]',
    sortDropdown: '[data-testid="sort-by-dropdown"]',
    sortTrigger: '[data-testid="catalog--sort-filter--trigger"]',
    sortTriggerText: '[data-testid="catalog--sort-filter--trigger--text"]',
  };

  // ---------------------------------------------------------------------------
  // i18n (follows the site language, falls back to English)
  // ---------------------------------------------------------------------------

  const STRINGS = {
    en: {
      inclShipping: 'incl. shipping',
      inclFeeShipping: 'incl. fee & shipping',
      pickupOnly: 'incl. · pickup only',
      sortOption: 'Real price: low to high',
      sortChip: 'Real price',
      item: 'item',
      fee: 'fee',
      shipping: 'shipping (cheapest)',
      freeShipping: 'free shipping',
      progress: 'Shipping prices',
      throttled: 'slowed down by Vinted',
      continuesIn: 'continues in', // + "23 s"
    },
    it: {
      inclShipping: 'incl. sped.',
      inclFeeShipping: 'incl. commissione e spedizione',
      pickupOnly: 'incl. · solo ritiro',
      sortOption: 'Prezzo reale (crescente)',
      sortChip: 'Prezzo reale',
      item: 'articolo',
      fee: 'commissione',
      shipping: 'spedizione (minima)',
      freeShipping: 'spedizione gratis',
      progress: 'Prezzi di spedizione',
      throttled: 'rallentato da Vinted',
      continuesIn: 'riprende tra', // + "23 s"
    },
    fr: {
      inclShipping: 'livraison incl.',
      inclFeeShipping: 'frais et livraison incl.',
      pickupOnly: 'incl. · remise en main propre',
      sortOption: 'Prix réel : croissant',
      sortChip: 'Prix réel',
      item: 'article',
      fee: 'frais',
      shipping: 'livraison (min.)',
      freeShipping: 'livraison gratuite',
      progress: 'Frais de livraison',
      throttled: 'ralenti par Vinted',
      continuesIn: 'reprise dans', // + "23 s"
    },
    de: {
      inclShipping: 'inkl. Versand',
      inclFeeShipping: 'inkl. Gebühr & Versand',
      pickupOnly: 'inkl. · nur Abholung',
      sortOption: 'Echter Preis: aufsteigend',
      sortChip: 'Echter Preis',
      item: 'Artikel',
      fee: 'Gebühr',
      shipping: 'Versand (günstigster)',
      freeShipping: 'kostenloser Versand',
      progress: 'Versandpreise',
      throttled: 'von Vinted gedrosselt',
      continuesIn: 'weiter in', // + "23 s"
    },
    es: {
      inclShipping: 'envío incl.',
      inclFeeShipping: 'tarifa y envío incl.',
      pickupOnly: 'incl. · solo recogida',
      sortOption: 'Precio real: de menor a mayor',
      sortChip: 'Precio real',
      item: 'artículo',
      fee: 'tarifa',
      shipping: 'envío (mín.)',
      freeShipping: 'envío gratis',
      progress: 'Precios de envío',
      throttled: 'ralentizado por Vinted',
      continuesIn: 'sigue en', // + "23 s"
    },
  };

  const LOCALE = document.documentElement.lang || navigator.language || 'en';
  const T = STRINGS[LOCALE.slice(0, 2).toLowerCase()] || STRINGS.en;

  const fmtCache = {};
  function fmt(amount, currency) {
    if (!fmtCache[currency]) {
      fmtCache[currency] = new Intl.NumberFormat(LOCALE, { style: 'currency', currency });
    }
    return fmtCache[currency].format(amount);
  }

  // ---------------------------------------------------------------------------
  // Pricing data: Vinted's own price-breakdown endpoint (the one behind the "incl." popup)
  // ---------------------------------------------------------------------------

  const memo = new Map(); // id -> Promise<info>
  const jobs = new Map(); // id -> job that is queued or running
  const queue = [];
  let active = 0;

  // The rate limit applies to all calls together, so the backoff is shared by the whole queue.
  let throttleLevel = 0; // number of doublings in effect, 0 = full speed
  let passedCalls = 0; // calls that got through since the level last changed
  let backoffRound = 0;
  let backoffTimer = null;
  let resetAt = 0; // while blocked: when the limit should be lifted, 0 = calls are getting through

  // price element -> id of the listing whose price it is waiting for
  const waitingFor = new WeakMap();

  function cacheGet(id) {
    try {
      const raw = sessionStorage.getItem(CACHE_PREFIX + id);
      if (!raw) return null;
      const { t, v } = JSON.parse(raw);
      return Date.now() - t < CACHE_TTL_MS ? v : null;
    } catch {
      return null;
    }
  }

  function cacheSet(id, v) {
    try {
      sessionStorage.setItem(CACHE_PREFIX + id, JSON.stringify({ t: Date.now(), v }));
    } catch {
      // storage full or unavailable: the in-memory cache is enough
    }
  }

  // With long waits the user may have moved on: don't spend the limit on cards that are gone.
  function isWanted(job) {
    for (const el of job.els) {
      if (el.isConnected && waitingFor.get(el) === job.id) return true;
    }
    return false;
  }

  function pump() {
    if (backoffTimer) return;
    // while throttled, probe with one call at a time
    const limit = throttleLevel > 0 ? 1 : CONCURRENCY;
    while (active < limit && queue.length) {
      const job = queue.shift();
      if (!isWanted(job)) {
        memo.delete(job.id); // if the listing comes back, the next scan asks again
        settle(job, job.reject, new Error('listing left the page'));
        continue;
      }
      active++;
      run(job).finally(() => {
        active--;
        pump();
      });
    }
  }

  function backOff() {
    const delay = Math.min(BACKOFF_BASE_MS * 2 ** throttleLevel, BACKOFF_MAX_MS) * (1 + Math.random() * 0.2);
    const untilReset = LIMIT_WINDOW_MS - ((Date.now() - LIMIT_RESET_MARGIN_MS) % LIMIT_WINDOW_MS);
    resetAt = Date.now() + untilReset;
    // stop counting at the maximum, or getting back to full speed would take ever longer
    if (BACKOFF_BASE_MS * 2 ** (throttleLevel - 1) < BACKOFF_MAX_MS) throttleLevel++;
    passedCalls = 0;
    backoffRound++;
    backoffTimer = setTimeout(() => {
      backoffTimer = null;
      pump();
    }, Math.min(delay, untilReset));
  }

  async function run(job) {
    const round = backoffRound;
    try {
      const r = await fetch(`${API_BASE}/pricing/public/api/v1/items/${job.id}/services`, {
        credentials: 'include',
      });
      // Calls sent before the latest backoff started say nothing about whether it was long enough.
      const current = round === backoffRound;
      if (r.status === 429) {
        queue.unshift(job);
        if (current) backOff();
        updateProgress();
        return;
      }
      if (current) resetAt = 0;
      if (current && throttleLevel > 0 && ++passedCalls >= RECOVERY_CALLS) {
        passedCalls = 0;
        throttleLevel--;
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const info = parseServices(await r.json());
      cacheSet(job.id, info);
      settle(job, job.resolve, info);
    } catch (e) {
      setTimeout(() => memo.delete(job.id), ERROR_COOLDOWN_MS);
      settle(job, job.reject, e);
    }
  }

  function enqueue(id, priceEl) {
    return new Promise((resolve, reject) => {
      const job = { id, els: new Set([priceEl]), resolve, reject };
      jobs.set(id, job);
      queue.push(job);
      progress.total++;
      updateProgress();
      pump();
    });
  }

  function settle(job, how, value) {
    jobs.delete(job.id);
    how(value);
    progress.done++;
    updateProgress();
  }

  function parseServices(j) {
    const total = j.total_amount; // item + buyer protection fee
    const services = j.services || {};
    const shipping = services.shipping;
    const fee = services.buyer_protection && services.buyer_protection.final_price;
    const ship = shipping && shipping.final_price;
    const currency = total.currency_code;
    const totalAmount = parseFloat(total.amount);
    const shipAmount = ship && ship.currency_code === currency ? parseFloat(ship.amount) : null;
    return {
      currency,
      total: totalAmount,
      fee: fee ? parseFloat(fee.amount) : null,
      shipping: shipAmount,
      pickupOnly: !!services.pickup_only || !!(shipping && shipping.pickup_only),
      real: shipAmount != null ? totalAmount + shipAmount : null,
    };
  }

  function getInfo(id, priceEl) {
    const job = jobs.get(id);
    if (job) job.els.add(priceEl);
    if (memo.has(id)) return memo.get(id);
    const cached = cacheGet(id);
    const p = cached ? Promise.resolve(cached) : enqueue(id, priceEl);
    memo.set(id, p);
    return p;
  }

  // ---------------------------------------------------------------------------
  // DOM helpers
  // ---------------------------------------------------------------------------

  function injectStyles() {
    const s = document.createElement('style');
    s.textContent = '[data-vrp-hidden] { display: none !important; }';
    document.head.appendChild(s);
  }

  // The original nodes belong to React: rather than changing their text (which React
  // would overwrite or trip over), hide them and render a sibling with the same classes.
  function overlay(original, key, text) {
    let mine = original.nextElementSibling;
    if (!mine || !mine.hasAttribute('data-vrp-for')) {
      mine = document.createElement(original.tagName);
      mine.setAttribute('data-vrp-for', '');
      original.insertAdjacentElement('afterend', mine);
    }
    // only write on change: every DOM write re-triggers the MutationObserver
    if (mine.className !== original.className) mine.className = original.className;
    if (mine.dataset.vrpKey !== key) mine.dataset.vrpKey = key;
    if (mine.textContent !== text) mine.textContent = text;
    if (!original.hasAttribute('data-vrp-hidden')) original.setAttribute('data-vrp-hidden', '');
    return mine;
  }

  function removeOverlay(original) {
    if (!original.hasAttribute('data-vrp-hidden')) return;
    original.removeAttribute('data-vrp-hidden');
    const mine = original.nextElementSibling;
    if (mine && mine.hasAttribute('data-vrp-for')) mine.remove();
  }

  function hasOverlay(original, key) {
    const mine = original.nextElementSibling;
    return !!mine && mine.hasAttribute('data-vrp-for') && mine.dataset.vrpKey === key;
  }

  // ---------------------------------------------------------------------------
  // Prices
  // ---------------------------------------------------------------------------

  function tooltip(info) {
    const parts = [`${fmt(info.total - (info.fee || 0), info.currency)} ${T.item}`];
    if (info.fee != null) parts.push(`${fmt(info.fee, info.currency)} ${T.fee}`);
    if (info.shipping === 0) parts.push(T.freeShipping);
    else if (info.shipping != null) parts.push(`${fmt(info.shipping, info.currency)} ${T.shipping}`);
    return parts.join(' + ');
  }

  function applyPrice(priceEl, id, gridItem, isSidebar) {
    if (hasOverlay(priceEl, id) || waitingFor.get(priceEl) === id) return;
    const labelEl = priceEl.parentElement.querySelector(SEL.feeLabel);

    // If the page reused this card for another listing, don't leave the old price on it.
    removeOverlay(priceEl);
    if (labelEl) removeOverlay(labelEl);
    if (gridItem) delete gridItem.dataset.vrpReal;

    waitingFor.set(priceEl, id);
    getInfo(id, priceEl).then(
      (info) => {
        if (waitingFor.get(priceEl) !== id) return; // reused for another listing meanwhile
        waitingFor.delete(priceEl);
        if (!priceEl.isConnected) return;
        let price, label;
        if (info.real != null) {
          price = info.real;
          label = `${isSidebar ? T.inclFeeShipping : T.inclShipping} (${fmt(info.shipping, info.currency)})`;
        } else if (info.pickupOnly) {
          price = info.total;
          label = T.pickupOnly;
        } else {
          return; // no shipping data: keep Vinted's price
        }
        overlay(priceEl, id, fmt(price, info.currency)).title = tooltip(info);
        if (labelEl) overlay(labelEl, id, label);
        if (gridItem) {
          gridItem.dataset.vrpReal = info.real != null ? String(info.real) : '';
          if (sortOn) scheduleSort();
        }
      },
      () => {
        // Vinted's price stays; a scan after the cool-off retries (a 429 never ends up here)
        if (waitingFor.get(priceEl) === id) waitingFor.delete(priceEl);
      }
    );
  }

  function itemIdFor(priceEl, gridItem) {
    const breakdown = priceEl.closest(SEL.breakdown);
    const m = breakdown && ITEM_TESTID_RE.exec(breakdown.dataset.testid);
    if (m) return m[1];
    const link = gridItem && gridItem.querySelector('a[href*="/items/"]');
    const hm = link && ITEM_HREF_RE.exec(link.getAttribute('href'));
    return hm ? hm[1] : null;
  }

  function scanPrices() {
    const pageItem = ITEM_PAGE_RE.exec(location.pathname);
    for (const priceEl of document.querySelectorAll(SEL.price)) {
      if (priceEl.closest(SEL.sidebar)) {
        if (pageItem) applyPrice(priceEl, pageItem[1], null, true);
        continue;
      }
      const gridItem = priceEl.closest(SEL.gridItem);
      const id = itemIdFor(priceEl, gridItem);
      if (id) applyPrice(priceEl, id, gridItem, false);
    }
  }

  // ---------------------------------------------------------------------------
  // Sorting ("Sort by" → Real price)
  // ---------------------------------------------------------------------------

  // Off by default and not persisted: it stays on until another sort option is
  // picked or the page is reloaded. Only the cards already loaded are reordered.
  let sortOn = false;
  let sortTimer = null;

  function scheduleSort() {
    if (sortTimer) return;
    sortTimer = setTimeout(() => {
      sortTimer = null;
      applySort();
    }, 150);
  }

  // The grid is a flex container, so CSS `order` reorders cards without moving React's nodes.
  function applySort() {
    for (const gi of document.querySelectorAll(SEL.gridItem)) {
      if (!sortOn) {
        gi.style.removeProperty('order');
        continue;
      }
      const v = gi.dataset.vrpReal;
      gi.style.order = v ? String(Math.round(parseFloat(v) * 100)) : String(UNKNOWN_ORDER);
    }
  }

  function setSort(on) {
    sortOn = on;
    applySort();
    syncSortUi();
  }

  // Vinted's own "Selected"/"Not selected" labels, read from its radios so they're localised.
  const radioLabels = { on: null, off: null };

  function syncSortUi() {
    const text = document.querySelector(SEL.sortTriggerText);
    if (text) {
      if (sortOn) overlay(text, 'sort', T.sortChip);
      else removeOverlay(text);
    }

    const dropdown = document.querySelector(SEL.sortDropdown);
    if (!dropdown) return;
    for (const input of dropdown.querySelectorAll('input[type="radio"]')) {
      if (input.value === SORT_VALUE) input.checked = sortOn;
      else if (sortOn) input.checked = false;
      const label = input.checked ? radioLabels.on : radioLabels.off;
      if (label) input.setAttribute('aria-label', label);
    }
  }

  function closeDropdown() {
    const trigger = document.querySelector(SEL.sortTrigger);
    if (trigger && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
  }

  function ensureSortOption() {
    const dropdown = document.querySelector(SEL.sortDropdown);
    if (!dropdown || dropdown.querySelector('[data-vrp-sort]')) return;
    const list = dropdown.querySelector('ul');
    const template = list && list.querySelector('li');
    if (!template) return;

    for (const input of dropdown.querySelectorAll('input[type="radio"]')) {
      radioLabels[input.checked ? 'on' : 'off'] = input.getAttribute('aria-label');
    }

    // A deep clone carries no React handlers: it's just markup with Vinted's styling.
    const li = template.cloneNode(true);
    li.setAttribute('data-vrp-sort', '');
    for (const el of li.querySelectorAll('[id]')) el.id = 'vrp-' + el.id;
    for (const el of li.querySelectorAll('[for]')) el.setAttribute('for', 'vrp-' + el.getAttribute('for'));
    for (const el of li.querySelectorAll('[data-testid]')) el.removeAttribute('data-testid');
    const title = li.querySelector('.web_ui__Cell__body .web_ui__Text__text');
    if (title) title.textContent = T.sortOption;
    const input = li.querySelector('input[type="radio"]');
    if (input) {
      input.value = SORT_VALUE;
      input.name = 'vrp_sort_by';
    }
    li.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setSort(true);
      closeDropdown();
    });
    list.appendChild(li);

    // picking one of Vinted's sort options turns ours off
    list.addEventListener(
      'click',
      (e) => {
        if (sortOn && !e.target.closest('[data-vrp-sort]')) setSort(false);
      },
      true
    );

    syncSortUi();
  }

  // ---------------------------------------------------------------------------
  // Progress bar (lower right corner, only while prices are being fetched)
  // ---------------------------------------------------------------------------

  const progress = { total: 0, done: 0 }; // API calls only, cached prices don't count
  let bar = null;
  let showTimer = null;
  let hideTimer = null;
  let countdownTimer = null;

  // Lives in a shadow root: the MutationObserver doesn't see its updates (they would trigger
  // endless scans) and Vinted's styles don't reach it.
  function createBar() {
    const host = document.createElement('div');
    host.setAttribute('data-vrp-progress', '');
    const root = host.attachShadow({ mode: 'open' });
    const add = (parent, tag, cls, text) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (text) el.textContent = text;
      return parent.appendChild(el);
    };
    add(root, 'style', '', `
      .box {
        position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
        box-sizing: border-box; width: 260px; padding: 10px 12px;
        border-radius: 8px; background: #fff; box-shadow: 0 2px 12px rgba(0, 0, 0, .25);
        font: 12px/1.4 system-ui, sans-serif; color: #171717;
        pointer-events: none; opacity: 0; visibility: hidden;
        transition: opacity .2s, visibility .2s;
      }
      .box.visible { opacity: 1; visibility: visible; }
      .text { display: flex; justify-content: space-between; gap: 8px; }
      .count, .countdown { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .track { height: 6px; margin-top: 6px; border-radius: 3px; background: #e5e5e5; overflow: hidden; }
      .fill { width: 0; height: 100%; border-radius: 3px; background: #007782; transition: width .2s, background-color .2s; }
      .note { display: none; margin-top: 4px; flex-wrap: wrap; justify-content: space-between; column-gap: 8px; color: #92400e; }
      .throttled .fill { background: #f59e0b; }
      .throttled .note { display: flex; }
    `);
    const box = add(root, 'div', 'box');
    box.setAttribute('role', 'progressbar');
    box.setAttribute('aria-label', T.progress);
    box.setAttribute('aria-valuemin', 0);
    const text = add(box, 'div', 'text');
    add(text, 'span', '', T.progress);
    const count = add(text, 'span', 'count');
    const fill = add(add(box, 'div', 'track'), 'div', 'fill');
    const note = add(box, 'div', 'note');
    add(note, 'span', '', T.throttled);
    const countdown = add(note, 'span', 'countdown');
    return { host, box, count, fill, countdown };
  }

  function paintBar() {
    if (!bar) return;
    const { total, done } = progress;
    bar.count.textContent = `${done} / ${total}`;
    bar.fill.style.width = `${total ? (done / total) * 100 : 0}%`;
    bar.box.setAttribute('aria-valuemax', total);
    bar.box.setAttribute('aria-valuenow', done);
    bar.box.classList.toggle('throttled', throttleLevel > 0);

    clearTimeout(countdownTimer);
    const left = resetAt - Date.now();
    bar.countdown.textContent = left > 0 ? `${T.continuesIn} ${Math.ceil(left / 1000)} s` : '';
    if (left > 0) countdownTimer = setTimeout(paintBar, left % 1000 || 1000); // when the number changes
  }

  function showBar() {
    showTimer = null;
    if (!bar) bar = createBar();
    if (!bar.host.isConnected) document.body.appendChild(bar.host);
    paintBar();
    bar.box.classList.add('visible');
  }

  function hideBar() {
    hideTimer = null;
    clearTimeout(countdownTimer);
    progress.total = progress.done = 0;
    if (bar) bar.box.classList.remove('visible');
  }

  function updateProgress() {
    if (progress.done < progress.total) {
      clearTimeout(hideTimer);
      hideTimer = null;
      const visible = bar && bar.host.isConnected && bar.box.classList.contains('visible');
      if (!visible && !showTimer) showTimer = setTimeout(showBar, PROGRESS_SHOW_DELAY_MS);
    } else {
      clearTimeout(showTimer);
      showTimer = null;
      if (!hideTimer) hideTimer = setTimeout(hideBar, PROGRESS_HIDE_DELAY_MS);
    }
    paintBar();
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  injectStyles();

  let scanQueued = false;
  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      scanPrices();
      ensureSortOption();
      if (sortOn) {
        syncSortUi();
        scheduleSort();
      }
    });
  }

  new MutationObserver(queueScan).observe(document.body, { childList: true, subtree: true });
  queueScan();
})();

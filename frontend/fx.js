/* Elevate FX: visual layer only. Loads after app.js and never changes its logic. */
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const MAX = 7;
  function bindTilt(el) {
    if (reduce || el._tilt) return;
    el._tilt = true;
    el.classList.add("tilt");
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      el.style.setProperty("--ry", `${(x - 0.5) * MAX * 2}deg`);
      el.style.setProperty("--rx", `${(0.5 - y) * MAX * 2}deg`);
      el.style.setProperty("--mx", `${x * 100}%`);
      el.style.setProperty("--my", `${y * 100}%`);
      el.style.setProperty("--gloss", 1);
    });
    const reset = () => {
      el.style.setProperty("--rx", "0deg");
      el.style.setProperty("--ry", "0deg");
      el.style.setProperty("--gloss", 0);
    };
    ["pointerleave", "pointercancel", "pointerup"].forEach((ev) => el.addEventListener(ev, reset));
  }
  document.querySelectorAll(".hero-summary-card, .fee-card").forEach(bindTilt);

  const COUNTER_IDS = [
    "t-summary-batches", "t-fee-collected", "t-fee-pending-badge",
    "att-total", "att-present", "att-absent",
    "fees-collected-val", "fees-pending-val",
    "p-att-pct", "p-fee-amount",
  ];
  const ease = (t) => 1 - Math.pow(1 - t, 3);

  function animateNumber(el) {
    const txt = el.textContent;
    if (txt === el._last) return;
    const m = txt.match(/\d[\d,]*(?:\.\d+)?/);
    if (!m || reduce) { el._last = txt; return; }

    const end = parseFloat(m[0].replace(/,/g, ""));
    const from = el._val || 0;
    const pre = txt.slice(0, m.index);
    const post = txt.slice(m.index + m[0].length);
    const dec = (m[0].split(".")[1] || "").length;
    const fmt = (n) => n.toLocaleString("en-IN", { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const start = performance.now();
    const dur = 700;

    cancelAnimationFrame(el._raf);
    const tick = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const cur = from + (end - from) * ease(t);
      const out = t < 1 ? pre + fmt(cur) + post : txt;
      el._last = out;
      el.textContent = out;
      el._val = cur;
      if (t < 1) el._raf = requestAnimationFrame(tick);
    };
    el._raf = requestAnimationFrame(tick);
  }

  const observer = new MutationObserver((records) => {
    new Set(records.map((r) => (r.target.nodeType === 3 ? r.target.parentNode : r.target)))
      .forEach((el) => el.id && COUNTER_IDS.includes(el.id) && animateNumber(el));
  });
  COUNTER_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    animateNumber(el);
  });

  let wrap;
  function toast(msg) {
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "toast-wrap";
      document.body.appendChild(wrap);
    }
    const t = document.createElement("div");
    t.className = "toast" + (/could not|fail|enter |fill |invalid|create a batch|first/i.test(msg) ? " err" : "");
    t.textContent = msg;
    wrap.appendChild(t);
    setTimeout(() => {
      t.classList.add("out");
      setTimeout(() => t.remove(), 260);
    }, 3200);
  }
  window.alert = (msg) => toast(String(msg));

  document.addEventListener("click", (e) => {
    if (e.target.closest(".seg-btn, .nav-btn, .btn-primary, .btn-success, .quick-tile")) {
      navigator.vibrate?.(8);
    }
  });
})();
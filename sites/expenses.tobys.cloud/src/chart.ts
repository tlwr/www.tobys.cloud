/** Drag a span of bars to set the date filter. Hover text comes from data-tip. */
export const CHART_SCRIPT = `(function () {
  var root = document.querySelector(".series");
  if (!root) return;
  var bars = Array.prototype.slice.call(root.querySelectorAll(".bar"));
  var tip = root.querySelector(".tip");
  var drag = null;
  var suppress = false;

  function hide() {
    if (tip) tip.hidden = true;
  }

  function show(bar) {
    if (!tip) return;
    var lines = [];
    try {
      lines = JSON.parse(bar.getAttribute("data-tip") || "[]");
    } catch (error) {
      lines = [];
    }
    tip.replaceChildren();
    lines.forEach(function (line, index) {
      var row = document.createElement("p");
      if (index === 0) row.className = "tip-label";
      row.textContent = line;
      tip.appendChild(row);
    });
    tip.hidden = false;
    var host = root.getBoundingClientRect();
    var box = bar.getBoundingClientRect();
    var left = box.left - host.left + box.width / 2 - tip.offsetWidth / 2;
    if (left < 0) left = 0;
    if (left + tip.offsetWidth > host.width) left = Math.max(0, host.width - tip.offsetWidth);
    var top = box.top - host.top - tip.offsetHeight - 8;
    if (top < 0) top = box.bottom - host.top + 8;
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }

  function clearPick() {
    bars.forEach(function (bar) { bar.classList.remove("picked"); });
  }

  function covering(x0, x1) {
    var left = Math.min(x0, x1);
    var right = Math.max(x0, x1);
    return bars.filter(function (bar) {
      var box = bar.getBoundingClientRect();
      return box.right >= left && box.left <= right;
    });
  }

  function go(from, to) {
    var url = new URL(root.getAttribute("data-base") || "/expenses", window.location.origin);
    url.searchParams.set("from", from);
    url.searchParams.set("to", to);
    window.location.assign(url.pathname + "?" + url.searchParams.toString());
  }

  bars.forEach(function (bar) { bar.removeAttribute("title"); });

  root.addEventListener("pointerdown", function (event) {
    var bar = event.target.closest(".bar");
    if (!bar || event.button !== 0) return;
    drag = { x: event.clientX, pointer: event.pointerId, captured: false };
  });

  root.addEventListener("pointermove", function (event) {
    if (drag && event.pointerId === drag.pointer) {
      if (!drag.captured && Math.abs(event.clientX - drag.x) >= 4) {
        drag.captured = true;
        root.setPointerCapture(event.pointerId);
      }
      if (!drag.captured) return;
      hide();
      clearPick();
      covering(drag.x, event.clientX).forEach(function (bar) { bar.classList.add("picked"); });
      return;
    }
    var bar = event.target.closest(".bar");
    if (bar) show(bar);
    else hide();
  });

  root.addEventListener("pointerleave", function () {
    hide();
    if (drag && !drag.captured) drag = null;
  });

  root.addEventListener("pointerup", function (event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    var startX = drag.x;
    var captured = drag.captured;
    var chosen = covering(startX, event.clientX);
    drag = null;
    clearPick();
    if (!captured) return;
    suppress = true;
    if (chosen.length < 2 || chosen.length === bars.length) return;
    var from = chosen[0].getAttribute("data-from");
    var to = chosen[chosen.length - 1].getAttribute("data-to");
    if (from && to) go(from, to);
  });

  root.addEventListener("pointercancel", function () {
    drag = null;
    clearPick();
  });

  root.addEventListener("click", function (event) {
    if (!suppress) return;
    event.preventDefault();
    event.stopPropagation();
    suppress = false;
  }, true);
})();`;

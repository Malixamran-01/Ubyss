/*
 * A Ubyss chat on any site (MVP item 30):
 *   <script src="https://ubyss.example.com/embed/chat.js" data-chat="https://ubyss.example.com/c/…" defer></script>
 * Adds a round button at the bottom right that opens the chat in a frame. data-open="true" starts it open;
 * data-label sets the button's name for screen readers.
 */
(function () {
  var script = document.currentScript;
  if (!script) return;
  var address = script.getAttribute("data-chat");
  if (!address || !/^https?:\/\/[^/]+\/c\/[^/?#]+$/.test(address)) return;
  var label = script.getAttribute("data-label") || "Chat";
  var curve = "cubic-bezier(0.22, 1, 0.36, 1)";
  if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) curve = "step-start";

  var button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-expanded", "false");
  button.style.cssText =
    "position:fixed;right:20px;bottom:20px;z-index:2147483646;width:52px;height:52px;border-radius:26px;border:0;cursor:pointer;" +
    "background:#1D3A8A;color:#fff;display:grid;place-items:center;transition:background 160ms " + curve + ";";
  button.onmouseenter = function () { button.style.background = "#24479F"; };
  button.onmouseleave = function () { button.style.background = "#1D3A8A"; };
  var talk =
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>';
  var close =
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  button.innerHTML = talk;

  var frame = null;
  function open(on) {
    if (on && !frame) {
      frame = document.createElement("iframe");
      frame.src = address;
      frame.title = label;
      frame.setAttribute("allow", "clipboard-write");
      frame.style.cssText =
        "position:fixed;right:20px;bottom:84px;z-index:2147483646;width:min(400px,calc(100vw - 40px));height:min(600px,calc(100vh - 120px));" +
        "border:1px solid rgba(237,237,237,.14);border-radius:16px;background:#111113;opacity:0;transform:translateY(8px);" +
        "transition:opacity 300ms " + curve + ",transform 300ms " + curve + ";";
      document.body.appendChild(frame);
    }
    if (!frame) return;
    frame.style.visibility = on ? "visible" : "hidden";
    requestAnimationFrame(function () {
      frame.style.opacity = on ? "1" : "0";
      frame.style.transform = on ? "none" : "translateY(8px)";
    });
    button.setAttribute("aria-expanded", on ? "true" : "false");
    button.innerHTML = on ? close : talk;
  }
  button.onclick = function () { open(button.getAttribute("aria-expanded") !== "true"); };
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && button.getAttribute("aria-expanded") === "true") { open(false); button.focus(); }
  });

  function mount() {
    document.body.appendChild(button);
    if (script.getAttribute("data-open") === "true") open(true);
  }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);
})();

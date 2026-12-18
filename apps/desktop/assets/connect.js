// The server chooser. It reaches the app only through window.ubyssDesktop (see src/preload.ts).
const $ = (id) => document.getElementById(id);
const show = (box, text) => {
  $(box).hidden = !text;
  $(`${box}-text`).textContent = text || "";
};
const busy = (on) => {
  for (const b of document.querySelectorAll("button")) b.disabled = on;
};
async function use(url) {
  busy(true);
  show("error", "");
  const result = await window.ubyssDesktop.useServer(url);
  busy(false);
  if (!result.ok) show("error", result.error);
}
window.ubyssDesktop.state().then((s) => {
  $("url").value = s.server ? s.server.replace(/^https:\/\//, "") : "";
  show("problem", s.problem);
  if (!s.canRunHere) $("here").nextElementSibling.textContent = "Uses the one already running here, such as Docker";
});
$("here").addEventListener("click", () => use(""));
$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  if ($("url").value.trim()) use($("url").value);
});

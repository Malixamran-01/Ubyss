import { animateMascot } from "../../web/src/ui/mascot.ts";

const stop = animateMascot(document.getElementById("mascot"), "plug");
window.addEventListener("pagehide", stop, { once: true });

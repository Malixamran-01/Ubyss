// Use the real desktop entrypoint without changing this computer's login items.
const { app } = require("electron");
app.setLoginItemSettings = () => {};
import("../apps/desktop/dist/main.mjs");

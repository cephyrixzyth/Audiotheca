// Paints the boot screen in the last-used theme's colors before the app loads, so a light or
// custom theme does not open on a flash of the default. Kept outside the bundle because it must
// run before first paint, and inline scripts are blocked by the desktop app's CSP.
(function () {
  try {
    var saved = JSON.parse(localStorage.getItem("audiotheca.theme.boot.v1") || "null");
    if (!saved) return;
    var root = document.documentElement;
    ["bg", "text", "muted"].forEach(function (key) {
      var value = saved[key];
      if (typeof value === "string" && CSS.supports("color", value)) root.style.setProperty("--boot-" + key, value);
    });
    if (saved.scheme === "light" || saved.scheme === "dark") root.style.colorScheme = saved.scheme;
  } catch (error) {
    // Storage blocked or malformed: keep the default dark boot screen.
  }
})();

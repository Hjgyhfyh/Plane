import { validTheme } from "./theme-values.js";

function initialTheme() {
  try {
    if (typeof window.planeDesktop?.getTheme === "function") {
      const theme = window.planeDesktop.getTheme();
      if (validTheme(theme)) return theme;
    } else {
      const request = new XMLHttpRequest();
      request.open("GET", "/api/preferences/theme", false);
      request.send(null);
      if (request.status >= 200 && request.status < 300) {
        const theme = JSON.parse(request.responseText)?.theme;
        if (validTheme(theme)) return theme;
      }
    }
  } catch {
    // The monochrome default is applied when the local settings file is unavailable.
  }
  return "mono";
}

document.documentElement.dataset.theme = initialTheme();

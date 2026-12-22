/* Blocking bootstrap: runs in <head> before CSS and body so the saved theme applies to the first frame. */
(function () {
  var valid = ["mono", "violet"];
  var theme = "mono";
  try {
    if (window.planeDesktop && typeof window.planeDesktop.getTheme === "function") {
      var desktopTheme = window.planeDesktop.getTheme();
      if (valid.indexOf(desktopTheme) >= 0) theme = desktopTheme;
    } else {
      var request = new XMLHttpRequest();
      request.open("GET", "/api/preferences/theme", false);
      request.send(null);
      if (request.status >= 200 && request.status < 300) {
        var data = JSON.parse(request.responseText);
        if (data && valid.indexOf(data.theme) >= 0) theme = data.theme;
      }
    }
  } catch (error) {
    theme = "mono";
  }
  document.documentElement.dataset.theme = theme;
})();

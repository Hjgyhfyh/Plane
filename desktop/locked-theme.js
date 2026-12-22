(function () {
  var valid = ["mono", "violet"];
  var theme = "mono";
  try {
    if (window.planeDesktop && typeof window.planeDesktop.getTheme === "function") {
      var saved = window.planeDesktop.getTheme();
      if (valid.indexOf(saved) >= 0) theme = saved;
    }
  } catch (error) {
    theme = "mono";
  }
  document.documentElement.dataset.theme = theme;
})();

export const appearanceText = {
  ru: {
    title: "Оформление",
    group: "Тема оформления",
    saveError: "Не удалось сохранить тему.",
    mono: "Чёрно-белая",
    violet: "Фиолетовая",
  },
  en: {
    title: "Appearance",
    group: "Color theme",
    saveError: "Could not save the theme.",
    mono: "Black & white",
    violet: "Violet",
  },
  es: {
    title: "Apariencia",
    group: "Tema de color",
    saveError: "No se pudo guardar el tema.",
    mono: "Blanco y negro",
    violet: "Violeta",
  },
  "zh-CN": {
    title: "外观",
    group: "配色主题",
    saveError: "无法保存主题设置。",
    mono: "黑白",
    violet: "紫色",
  },
};

export const themeOptions = Object.freeze([
  { id: "mono", swatch: "mono" },
  { id: "violet", swatch: "violet" },
]);

export function appearanceFor(locale) {
  return appearanceText[locale] ?? appearanceText.ru;
}

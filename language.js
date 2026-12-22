export const languages = [
  { locale: "ru", name: "RU", label: "Язык обновлений и событий входа", saveError: "Не удалось сохранить язык." },
  { locale: "en", name: "EN", label: "Language for updates and sign-in events", saveError: "Could not save the language." },
  {
    locale: "es", name: "ES", label: "Idioma de las actualizaciones y los eventos de inicio de sesión",
    saveError: "No se pudo guardar el idioma.",
  },
  { locale: "zh-CN", name: "简体中文", label: "更新和登录事件的语言", saveError: "无法保存语言设置。" },
];

/** @param {unknown} value */
export function validLanguage(value) {
  return languages.some(({ locale }) => locale === value);
}

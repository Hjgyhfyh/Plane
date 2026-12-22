export function trayMenuTemplate({ onOpen, onLock, onQuit } = {}) {
  return [
    { label: "Открыть Plane", click: () => onOpen?.() },
    { label: "Заблокировать", click: () => onLock?.() },
    { type: "separator" },
    { label: "Выйти", click: () => onQuit?.() },
  ];
}

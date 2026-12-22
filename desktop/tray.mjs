export function trayMenuTemplate({ onOpen, onLock, onQuit, labels } = {}) {
  const text = { open: "Открыть Plane", lock: "Заблокировать", quit: "Выйти", ...labels };
  return [
    { label: text.open, click: () => onOpen?.() },
    { label: text.lock, click: () => onLock?.() },
    { type: "separator" },
    { label: text.quit, click: () => onQuit?.() },
  ];
}

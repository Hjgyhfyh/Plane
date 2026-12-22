/**
 * @param {{ onOpen?: () => void, onLock?: () => void, onQuit?: () => void, labels?: { open?: string, lock?: string, quit?: string } }} [options]
 * @returns {any[]}
 */
export function trayMenuTemplate(options = {}) {
  const { onOpen, onLock, onQuit, labels } = options;
  const text = { open: "Открыть Plane", lock: "Заблокировать", quit: "Выйти", ...labels };
  return [
    { label: text.open, click: () => onOpen?.() },
    { label: text.lock, click: () => onLock?.() },
    { type: "separator" },
    { label: text.quit, click: () => onQuit?.() },
  ];
}

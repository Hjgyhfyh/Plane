import { backupFileType, maxImportBytes, maxImportFiles } from "./import-formats.js";

export function selectedBackups(files) {
  return Array.from(files, (file) => ({ file, path: file.webkitRelativePath || file.name }))
    .filter(({ path }) => backupFileType(path));
}

export async function droppedBackups(transfer) {
  const items = Array.from(transfer.items || []).filter((item) => item.kind === "file")
    .map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  if (!items.length) return selectedBackups(transfer.files);
  const files = [];
  let inspected = 0;
  async function walk(entry) {
    if (++inspected > 10_000 || files.length > maxImportFiles) {
      throw new Error("Слишком много файлов. Разделите резервные копии на несколько партий.");
    }
    if (entry.isFile) {
      if (backupFileType(entry.name)) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        files.push({ file, path: entry.fullPath.replace(/^\//, "") });
      }
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    }
  }
  for (const { entry, file } of items) {
    if (entry) await walk(entry);
    else if (file) files.push(...selectedBackups([file]));
  }
  return files;
}

export function batchForm(files, passcode) {
  if (!files.length) throw new Error("Добавьте .session, ZIP или папку tdata.");
  if (files.length > maxImportFiles || files.reduce((total, { file }) => total + file.size, 0) > maxImportBytes) {
    throw new Error("Разделите резервные копии на партии до 100 файлов и 96 МБ.");
  }
  const body = new FormData();
  body.set("passcode", passcode);
  for (const { file, path } of files) body.append("files", file, path);
  return body;
}

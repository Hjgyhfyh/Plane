/**
 * Localized strings for desktop dialogs and desktop-only error codes.
 * Kept separate from ui-text.js so desktop translation work stays isolated.
 * @typedef {"ru" | "en" | "es" | "zh-CN"} DesktopLocale
 */

const locales = /** @type {DesktopLocale[]} */ (["ru", "en", "es", "zh-CN"]);

/** @type {Record<string, Record<DesktopLocale, string>>} */
export const desktopErrors = {
  VAULT_HEADER_DAMAGED: {
    ru: "Повреждён заголовок ключа Plane.",
    en: "The Plane key header is damaged.",
    es: "El encabezado de la clave de Plane está dañado.",
    "zh-CN": "Plane 密钥文件头已损坏。",
  },
  VAULT_VERSION_INCOMPATIBLE: {
    ru: "Версия ключа Plane несовместима с приложением.",
    en: "The Plane key version is incompatible with this app.",
    es: "La versión de la clave de Plane no es compatible con la aplicación.",
    "zh-CN": "Plane 密钥版本与此应用不兼容。",
  },
  VAULT_WRONG_PASSWORD: {
    ru: "Неверный мастер-пароль или повреждён ключ Plane.",
    en: "The master password is incorrect or the Plane key is damaged.",
    es: "La contraseña maestra es incorrecta o la clave de Plane está dañada.",
    "zh-CN": "主密码错误或 Plane 密钥已损坏。",
  },
  VAULT_PASSWORD_LENGTH: {
    ru: "Введите мастер-пароль длиной до 1024 байт.",
    en: "Enter a master password of up to 1024 bytes.",
    es: "Introduce una contraseña maestra de hasta 1024 bytes.",
    "zh-CN": "请输入不超过 1024 字节的主密码。",
  },
  VAULT_PROTECTOR_UNAVAILABLE: {
    ru: "Защита ключей Windows сейчас недоступна.",
    en: "Windows key protection is currently unavailable.",
    es: "La protección de claves de Windows no está disponible ahora.",
    "zh-CN": "Windows 密钥保护当前不可用。",
  },
  VAULT_KEY_UNAVAILABLE: {
    ru: "Ключ Plane недоступен в этом профиле Windows или повреждён.",
    en: "The Plane key is unavailable in this Windows profile or is damaged.",
    es: "La clave de Plane no está disponible en este perfil de Windows o está dañada.",
    "zh-CN": "Plane 密钥在此 Windows 配置文件中不可用或已损坏。",
  },
  VAULT_KEY_MISSING: {
    ru: "Ключ существующего хранилища Plane отсутствует. Восстановите файл ключа в исходном профиле Windows.",
    en: "The key for the existing Plane vault is missing. Restore the key file in the original Windows profile.",
    es: "Falta la clave del almacén de Plane existente. Restaura el archivo de clave en el perfil original de Windows.",
    "zh-CN": "现有 Plane 存储库的密钥缺失。请在原 Windows 配置文件中恢复密钥文件。",
  },
  VAULT_PASSWORD_SHORT: {
    ru: "Новый мастер-пароль должен содержать не менее 12 символов.",
    en: "The new master password must contain at least 12 characters.",
    es: "La nueva contraseña maestra debe tener al menos 12 caracteres.",
    "zh-CN": "新主密码必须至少包含 12 个字符。",
  },
  VAULT_HELLO_ALREADY_CONFIGURED: {
    ru: "Хранилище Plane уже создано. Пропустить мастер-пароль для существующего хранилища нельзя.",
    en: "The Plane vault is already created. You cannot skip the master password for an existing vault.",
    es: "El almacén de Plane ya está creado. No se puede omitir la contraseña maestra para un almacén existente.",
    "zh-CN": "Plane 存储库已创建。现有存储库不能跳过主密码。",
  },
  VAULT_HELLO_FRESH_ONLY: {
    ru: "Хранилище без мастер-пароля доступно только для нового хранилища. Старые базы, перенос и восстановление открываются по мастер-паролю.",
    en: "A vault without a master password is only available for a new vault. Old databases, migration and recovery require a master password.",
    es: "Un almacén sin contraseña maestra solo está disponible para un almacén nuevo. Las bases antiguas, la migración y la recuperación requieren una contraseña maestra.",
    "zh-CN": "无主密码的存储库仅适用于新存储库。旧数据库、迁移和恢复需要使用主密码。",
  },
  VAULT_HELLO_NOT_CONFIGURED: {
    ru: "Windows Hello не настроен в этом профиле Windows. Создайте мастер-пароль.",
    en: "Windows Hello is not set up for this Windows profile. Create a master password.",
    es: "Windows Hello no está configurado en este perfil de Windows. Crea una contraseña maestra.",
    "zh-CN": "此 Windows 配置文件未设置 Windows Hello。请创建主密码。",
  },
  VAULT_HELLO_NOT_SUPPORTED: {
    ru: "Windows Hello не поддерживается на этом компьютере. Создайте мастер-пароль.",
    en: "Windows Hello is not supported on this computer. Create a master password.",
    es: "Windows Hello no es compatible con este equipo. Crea una contraseña maestra.",
    "zh-CN": "此计算机不支持 Windows Hello。请创建主密码。",
  },
  VAULT_HELLO_DISABLED_BY_POLICY: {
    ru: "Windows Hello отключён политикой Windows. Создайте мастер-пароль.",
    en: "Windows Hello is disabled by Windows policy. Create a master password.",
    es: "Windows Hello está deshabilitado por la directiva de Windows. Crea una contraseña maestra.",
    "zh-CN": "Windows 策略已禁用 Windows Hello。请创建主密码。",
  },
  VAULT_HELLO_DEVICE_BUSY: {
    ru: "Устройство Windows Hello сейчас занято. Создайте мастер-пароль.",
    en: "The Windows Hello device is busy. Create a master password.",
    es: "El dispositivo de Windows Hello está ocupado. Crea una contraseña maestra.",
    "zh-CN": "Windows Hello 设备当前正忙。请创建主密码。",
  },
  VAULT_HELLO_PLATFORM_UNAVAILABLE: {
    ru: "Windows Hello доступен только в Windows. Создайте мастер-пароль.",
    en: "Windows Hello is only available on Windows. Create a master password.",
    es: "Windows Hello solo está disponible en Windows. Crea una contraseña maestra.",
    "zh-CN": "Windows Hello 仅在 Windows 上可用。请创建主密码。",
  },
  VAULT_HELLO_UNAVAILABLE: {
    ru: "Windows Hello сейчас недоступен. Создайте мастер-пароль.",
    en: "Windows Hello is currently unavailable. Create a master password.",
    es: "Windows Hello no está disponible en este momento. Crea una contraseña maestra.",
    "zh-CN": "Windows Hello 当前不可用。请创建主密码。",
  },
  VAULT_HELLO_CANCELLED: {
    ru: "Подтверждение Windows Hello отменено или не выполнено.",
    en: "Windows Hello confirmation was cancelled or not completed.",
    es: "Se canceló o no se completó la confirmación de Windows Hello.",
    "zh-CN": "Windows Hello 确认已取消或未完成。",
  },
  VAULT_HELLO_KEY_NOT_FOUND: {
    ru: "Ключ Windows Hello для этого хранилища не найден в этом профиле Windows или был удалён.",
    en: "The Windows Hello key for this vault was not found in this Windows profile or was deleted.",
    es: "La clave de Windows Hello para este almacén no se encontró en este perfil de Windows o se eliminó.",
    "zh-CN": "在此 Windows 配置文件中未找到该存储库的 Windows Hello 密钥，或其已被删除。",
  },
  VAULT_HELLO_UNSUPPORTED_PLATFORM: {
    ru: "Windows Hello доступен только в Windows.",
    en: "Windows Hello is only available on Windows.",
    es: "Windows Hello solo está disponible en Windows.",
    "zh-CN": "Windows Hello 仅在 Windows 上可用。",
  },
  VAULT_HELLO_CONFIRMATION_FAILED: {
    ru: "Windows Hello сейчас недоступен или не удалось подтвердить вход в этом профиле Windows.",
    en: "Windows Hello is unavailable or sign-in could not be confirmed in this Windows profile.",
    es: "Windows Hello no está disponible o no se pudo confirmar el inicio de sesión en este perfil de Windows.",
    "zh-CN": "Windows Hello 当前不可用，或无法在此 Windows 配置文件中确认登录。",
  },
  VAULT_HELLO_CREATE_FAILED: {
    ru: "Не удалось создать защищённый ключ Windows Hello. Создайте мастер-пароль.",
    en: "Could not create the protected Windows Hello key. Create a master password.",
    es: "No se pudo crear la clave protegida de Windows Hello. Crea una contraseña maestra.",
    "zh-CN": "无法创建受保护的 Windows Hello 密钥。请创建主密码。",
  },
  VAULT_HELLO_KEY_CREATE_FAILED: {
    ru: "Не удалось создать защищённый ключ Windows Hello.",
    en: "Could not create the protected Windows Hello key.",
    es: "No se pudo crear la clave protegida de Windows Hello.",
    "zh-CN": "无法创建受保护的 Windows Hello 密钥。",
  },
  VAULT_NOT_CONFIGURED: {
    ru: "Хранилище Plane ещё не создано. Создайте мастер-пароль или новое хранилище с Windows Hello.",
    en: "The Plane vault has not been created yet. Create a master password or a new vault with Windows Hello.",
    es: "El almacén de Plane aún no se ha creado. Crea una contraseña maestra o un almacén nuevo con Windows Hello.",
    "zh-CN": "Plane 存储库尚未创建。请创建主密码或使用 Windows Hello 创建新存储库。",
  },
  VAULT_PASSWORD_REQUIRED: {
    ru: "Хранилище Plane защищено мастер-паролем. Введите мастер-пароль.",
    en: "The Plane vault is protected by a master password. Enter the master password.",
    es: "El almacén de Plane está protegido con una contraseña maestra. Introduce la contraseña maestra.",
    "zh-CN": "Plane 存储库受主密码保护。请输入主密码。",
  },
  VAULT_HELLO_REQUIRED: {
    ru: "Хранилище Plane защищено через Windows Hello. Подтвердите вход через Windows Hello.",
    en: "The Plane vault is protected with Windows Hello. Confirm sign-in with Windows Hello.",
    es: "El almacén de Plane está protegido con Windows Hello. Confirma el inicio de sesión con Windows Hello.",
    "zh-CN": "Plane 存储库受 Windows Hello 保护。请使用 Windows Hello 确认登录。",
  },
  VAULT_STORAGE_KEY_UNAVAILABLE: {
    ru: "Ключ хранилища недоступен. Разблокируйте Plane заново.",
    en: "The vault key is unavailable. Unlock Plane again.",
    es: "La clave del almacén no está disponible. Desbloquea Plane de nuevo.",
    "zh-CN": "存储库密钥不可用。请重新解锁 Plane。",
  },
  VAULT_RESTORE_PARAMS_INVALID: {
    ru: "Не удалось прочитать параметры восстановления резервной копии.",
    en: "Could not read the backup restore parameters.",
    es: "No se pudieron leer los parámetros de restauración de la copia de seguridad.",
    "zh-CN": "无法读取备份恢复参数。",
  },
  VAULT_SERVICE_NOT_RUNNING: {
    ru: "Служба Plane не запущена.",
    en: "The Plane service is not running.",
    es: "El servicio de Plane no está en ejecución.",
    "zh-CN": "Plane 服务未运行。",
  },
  VAULT_SERVICE_COMMAND_FAILED: {
    ru: "Не удалось выполнить операцию.",
    en: "Could not complete the operation.",
    es: "No se pudo completar la operación.",
    "zh-CN": "无法完成操作。",
  },
  EXPORT_ACCOUNT_INVALID: {
    ru: "Проверьте аккаунт и формат экспорта.",
    en: "Check the account and export format.",
    es: "Comprueba la cuenta y el formato de exportación.",
    "zh-CN": "请检查账号和导出格式。",
  },
  EXPORT_PERMIT_MISMATCH: {
    ru: "Разрешение выдано для другого аккаунта или формата.",
    en: "The permit was issued for a different account or format.",
    es: "El permiso se emitió para otra cuenta o formato.",
    "zh-CN": "该许可针对其他账号或格式。",
  },
  SERVICE_COMMAND_UNKNOWN: {
    ru: "Неизвестная команда службы Plane.",
    en: "Unknown Plane service command.",
    es: "Comando desconocido del servicio de Plane.",
    "zh-CN": "未知的 Plane 服务命令。",
  },
  EXPORT_OPERATION_FAILED: {
    ru: "Не удалось выполнить операцию экспорта.",
    en: "Could not complete the export operation.",
    es: "No se pudo completar la operación de exportación.",
    "zh-CN": "无法完成导出操作。",
  },
  EXPORT_SESSION_UNAVAILABLE: {
    ru: "Экспорт сессии доступен только в приложении Plane для Windows.",
    en: "Session export is only available in the Plane app for Windows.",
    es: "La exportación de sesión solo está disponible en la aplicación Plane para Windows.",
    "zh-CN": "会话导出仅在 Windows 版 Plane 应用中可用。",
  },
  EXPORT_FORMAT_UNKNOWN: {
    ru: "Неизвестный формат экспорта.",
    en: "Unknown export format.",
    es: "Formato de exportación desconocido.",
    "zh-CN": "未知的导出格式。",
  },
  BACKUP_EXPORT_FAILED: {
    ru: "Не удалось создать резервную копию Plane.",
    en: "Could not create the Plane backup.",
    es: "No se pudo crear la copia de seguridad de Plane.",
    "zh-CN": "无法创建 Plane 备份。",
  },
  RESTORE_FAILED: {
    ru: "Не удалось восстановить резервную копию.",
    en: "Could not restore the backup.",
    es: "No se pudo restaurar la copia de seguridad.",
    "zh-CN": "无法恢复备份。",
  },
  BACKUP_OPTIONS_INVALID: {
    ru: "Проверьте состав резервной копии.",
    en: "Check the backup contents.",
    es: "Comprueba el contenido de la copia de seguridad.",
    "zh-CN": "请检查备份内容。",
  },
  BACKUP_ACCOUNTS_INVALID: {
    ru: "Проверьте список аккаунтов для резервной копии.",
    en: "Check the list of accounts for the backup.",
    es: "Comprueba la lista de cuentas para la copia de seguridad.",
    "zh-CN": "请检查备份的账号列表。",
  },
  BACKUP_ACCOUNTS_REQUIRED: {
    ru: "Выберите аккаунты для резервной копии.",
    en: "Select accounts for the backup.",
    es: "Selecciona cuentas para la copia de seguridad.",
    "zh-CN": "请选择要备份的账号。",
  },
  BACKUP_ACCOUNTS_LIMIT: {
    ru: "В одной резервной копии можно сохранить не более {{max}} аккаунтов.",
    en: "A single backup can contain at most {{max}} accounts.",
    es: "Una copia de seguridad puede contener como máximo {{max}} cuentas.",
    "zh-CN": "单个备份最多可保存 {{max}} 个账号。",
  },
  BACKUP_PASSWORD_REQUIRED: {
    ru: "Введите пароль резервной копии.",
    en: "Enter the backup password.",
    es: "Introduce la contraseña de la copia de seguridad.",
    "zh-CN": "请输入备份密码。",
  },
  BACKUP_PASSWORD_SHORT: {
    ru: "Пароль резервной копии должен содержать не менее {{min}} символов.",
    en: "The backup password must contain at least {{min}} characters.",
    es: "La contraseña de la copia de seguridad debe tener al menos {{min}} caracteres.",
    "zh-CN": "备份密码必须至少包含 {{min}} 个字符。",
  },
  BACKUP_FORMAT_INVALID: {
    ru: "Файл не является резервной копией Plane или повреждён.",
    en: "The file is not a Plane backup or is damaged.",
    es: "El archivo no es una copia de seguridad de Plane o está dañado.",
    "zh-CN": "该文件不是 Plane 备份或已损坏。",
  },
  BACKUP_FORMAT_UNSUPPORTED: {
    ru: "Формат резервной копии Plane не поддерживается или повреждён.",
    en: "The Plane backup format is unsupported or damaged.",
    es: "El formato de la copia de seguridad de Plane no es compatible o está dañado.",
    "zh-CN": "Plane 备份格式不受支持或已损坏。",
  },
  PLANE_BACKUP_TOO_LARGE: {
    ru: "Резервная копия Plane превышает допустимый размер.",
    en: "The Plane backup exceeds the allowed size.",
    es: "La copia de seguridad de Plane supera el tamaño permitido.",
    "zh-CN": "Plane 备份超出允许大小。",
  },
  BACKUP_HEADER_TOO_LARGE: {
    ru: "Заголовок резервной копии слишком большой.",
    en: "The backup header is too large.",
    es: "El encabezado de la copia de seguridad es demasiado grande.",
    "zh-CN": "备份文件头过大。",
  },
  BACKUP_DESCRIPTION_TOO_LARGE: {
    ru: "Описание резервной копии слишком большое.",
    en: "The backup description is too large.",
    es: "La descripción de la copia de seguridad es demasiado grande.",
    "zh-CN": "备份说明过大。",
  },
  BACKUP_DATA_MISMATCH: {
    ru: "Данные резервной копии не совпадают с описанием.",
    en: "The backup data does not match its description.",
    es: "Los datos de la copia de seguridad no coinciden con su descripción.",
    "zh-CN": "备份数据与说明不匹配。",
  },
  BACKUP_DECRYPT_FAILED: {
    ru: "Неверный пароль резервной копии или файл повреждён.",
    en: "The backup password is incorrect or the file is damaged.",
    es: "La contraseña de la copia de seguridad es incorrecta o el archivo está dañado.",
    "zh-CN": "备份密码错误或文件已损坏。",
  },
  BACKUP_UNPACK_FAILED: {
    ru: "Не удалось распаковать резервную копию Plane.",
    en: "Could not unpack the Plane backup.",
    es: "No se pudo desempaquetar la copia de seguridad de Plane.",
    "zh-CN": "无法解压 Plane 备份。",
  },
  BACKUP_UNPACKED_TOO_LARGE: {
    ru: "Распакованная резервная копия слишком большая.",
    en: "The unpacked backup is too large.",
    es: "La copia de seguridad desempaquetada es demasiado grande.",
    "zh-CN": "解压后的备份过大。",
  },
  BACKUP_INTEGRITY_FAILED: {
    ru: "Содержимое резервной копии не прошло проверку целостности.",
    en: "The backup contents failed the integrity check.",
    es: "El contenido de la copia de seguridad no superó la comprobación de integridad.",
    "zh-CN": "备份内容未通过完整性检查。",
  },
  BACKUP_WRITE_PATH_INVALID: {
    ru: "Недопустимый путь для сохранения файла.",
    en: "Invalid path for saving the file.",
    es: "Ruta no válida para guardar el archivo.",
    "zh-CN": "保存文件的路径无效。",
  },
  BACKUP_WRITE_VERIFY_FAILED: {
    ru: "Проверка полного чтения записанного файла не пройдена.",
    en: "The written file failed the read-back verification.",
    es: "El archivo escrito no superó la comprobación de lectura completa.",
    "zh-CN": "写入的文件未通过回读校验。",
  },
  BACKUP_READBACK_FAILED: {
    ru: "Проверка полного чтения резервной копии не пройдена.",
    en: "The backup failed the read-back verification.",
    es: "La copia de seguridad no superó la comprobación de lectura completa.",
    "zh-CN": "备份未通过回读校验。",
  },
  BACKUP_OPEN_FAILED: {
    ru: "Не удалось открыть файл резервной копии.",
    en: "Could not open the backup file.",
    es: "No se pudo abrir el archivo de la copia de seguridad.",
    "zh-CN": "无法打开备份文件。",
  },
  BACKUP_READ_FAILED: {
    ru: "Не удалось прочитать файл резервной копии.",
    en: "Could not read the backup file.",
    es: "No se pudo leer el archivo de la copia de seguridad.",
    "zh-CN": "无法读取备份文件。",
  },
  BACKUP_FILE_TOO_LARGE: {
    ru: "Файл резервной копии превышает допустимый размер.",
    en: "The backup file exceeds the allowed size.",
    es: "El archivo de la copia de seguridad supera el tamaño permitido.",
    "zh-CN": "备份文件超出允许大小。",
  },
  RESTORE_SNAPSHOT_NOT_DATABASE: {
    ru: "Содержимое резервной копии не является базой Plane.",
    en: "The backup contents are not a Plane database.",
    es: "El contenido de la copia de seguridad no es una base de Plane.",
    "zh-CN": "备份内容不是 Plane 数据库。",
  },
  RESTORE_SNAPSHOT_INTEGRITY_FAILED: {
    ru: "Проверка целостности снимка резервной копии не пройдена.",
    en: "The backup snapshot failed the integrity check.",
    es: "El snapshot de la copia de seguridad no superó la comprobación de integridad.",
    "zh-CN": "备份快照未通过完整性检查。",
  },
  RESTORE_SNAPSHOT_LINKS_FAILED: {
    ru: "В снимке резервной копии нарушены связи между записями.",
    en: "The backup snapshot has broken record links.",
    es: "El snapshot de la copia de seguridad tiene vínculos entre registros rotos.",
    "zh-CN": "备份快照中的记录关联已损坏。",
  },
  RESTORE_SCHEMA_UPDATE_FAILED: {
    ru: "Не удалось обновить схему резервной копии до текущей версии.",
    en: "Could not update the backup schema to the current version.",
    es: "No se pudo actualizar el esquema de la copia de seguridad a la versión actual.",
    "zh-CN": "无法将备份架构更新到当前版本。",
  },
  RESTORE_UNAVAILABLE: {
    ru: "Восстановление копии доступно только для защищённого хранилища Plane.",
    en: "Backup restore is only available for a protected Plane vault.",
    es: "La restauración de copias solo está disponible para un almacén protegido de Plane.",
    "zh-CN": "仅受保护的 Plane 存储库可恢复备份。",
  },
  RESTORE_SCHEMA_INCOMPATIBLE: {
    ru: "Восстановленная база Plane имеет несовместимую версию схемы.",
    en: "The restored Plane database has an incompatible schema version.",
    es: "La base de Plane restaurada tiene una versión de esquema incompatible.",
    "zh-CN": "恢复后的 Plane 数据库架构版本不兼容。",
  },
  RESTORE_VALIDATION_FAILED: {
    ru: "Резервная копия повреждена или несовместима с этой версией Plane.",
    en: "The backup is damaged or incompatible with this Plane version.",
    es: "La copia de seguridad está dañada o no es compatible con esta versión de Plane.",
    "zh-CN": "备份已损坏或与此版本的 Plane 不兼容。",
  },
  EXPORT_ACTION_UNKNOWN: {
    ru: "Неизвестное действие экспорта.",
    en: "Unknown export action.",
    es: "Acción de exportación desconocida.",
    "zh-CN": "未知的导出操作。",
  },
  EXPORT_PERMIT_MISSING: {
    ru: "Нет одноразового разрешения на запись файла.",
    en: "A one-time file write permit is missing.",
    es: "Falta un permiso de escritura de archivo de un solo uso.",
    "zh-CN": "缺少一次性文件写入许可。",
  },
  EXPORT_PERMIT_USED: {
    ru: "Разрешение на запись уже использовано.",
    en: "The write permit has already been used.",
    es: "El permiso de escritura ya se ha utilizado.",
    "zh-CN": "写入许可已被使用。",
  },
  EXPORT_PERMIT_ACTION: {
    ru: "Разрешение выдано для другой операции.",
    en: "The permit was issued for a different operation.",
    es: "El permiso se emitió para otra operación.",
    "zh-CN": "该许可针对其他操作。",
  },
  EXPORT_PERMIT_EXPIRED: {
    ru: "Срок действия разрешения на запись истёк.",
    en: "The write permit has expired.",
    es: "El permiso de escritura ha caducado.",
    "zh-CN": "写入许可已过期。",
  },
  EXPORT_PATH_INVALID: {
    ru: "Недопустимый путь для сохранения файла.",
    en: "Invalid path for saving the file.",
    es: "Ruta no válida para guardar el archivo.",
    "zh-CN": "保存文件的路径无效。",
  },
  EXPORT_SESSION_PREPARE_FAILED: {
    ru: "Не удалось подготовить файл сессии. Проверьте сохранность сессии в Plane.",
    en: "Could not prepare the session file. Check that the session is intact in Plane.",
    es: "No se pudo preparar el archivo de sesión. Comprueba que la sesión esté intacta en Plane.",
    "zh-CN": "无法准备会话文件。请检查 Plane 中的会话是否完好。",
  },
  EXPORT_SESSION_SIZE_INVALID: {
    ru: "Не удалось подготовить файл сессии допустимого размера.",
    en: "Could not prepare a session file of an allowed size.",
    es: "No se pudo preparar un archivo de sesión de tamaño permitido.",
    "zh-CN": "无法准备大小允许的会话文件。",
  },
  EXPORT_SESSION_CHANGED: {
    ru: "Сессия аккаунта изменилась. Повторите экспорт.",
    en: "The account session has changed. Repeat the export.",
    es: "La sesión de la cuenta ha cambiado. Repite la exportación.",
    "zh-CN": "账号会话已更改。请重新导出。",
  },
  EXPORT_PERMIT_ACCOUNTS_MISMATCH: {
    ru: "Разрешение выдано для другого состава резервной копии.",
    en: "The permit was issued for a different backup composition.",
    es: "El permiso se emitió para otra composición de la copia de seguridad.",
    "zh-CN": "该许可针对其他备份内容。",
  },
  EXPORT_ACCOUNTS_REMOVED: {
    ru: "Некоторые выбранные аккаунты уже удалены. Обновите выбор и повторите экспорт.",
    en: "Some selected accounts have already been deleted. Refresh the selection and repeat the export.",
    es: "Algunas cuentas seleccionadas ya se han eliminado. Actualiza la selección y repite la exportación.",
    "zh-CN": "部分所选账号已被删除。请刷新选择并重新导出。",
  },
  EXPORT_SNAPSHOT_FAILED: {
    ru: "Не удалось подготовить снимок базы Plane.",
    en: "Could not prepare the Plane database snapshot.",
    es: "No se pudo preparar el snapshot de la base de Plane.",
    "zh-CN": "无法准备 Plane 数据库快照。",
  },
  DESKTOP_WINDOW_UNAVAILABLE_EXPORT: {
    ru: "Окно Plane недоступно для экспорта.",
    en: "The Plane window is unavailable for export.",
    es: "La ventana de Plane no está disponible para exportar.",
    "zh-CN": "Plane 窗口不可用于导出。",
  },
  DESKTOP_WINDOW_UNAVAILABLE_BACKUP: {
    ru: "Окно Plane недоступно для резервной копии.",
    en: "The Plane window is unavailable for backup.",
    es: "La ventana de Plane no está disponible para la copia de seguridad.",
    "zh-CN": "Plane 窗口不可用于备份。",
  },
  DESKTOP_WINDOW_UNAVAILABLE_RESTORE: {
    ru: "Окно Plane недоступно для восстановления.",
    en: "The Plane window is unavailable for restore.",
    es: "La ventana de Plane no está disponible para la restauración.",
    "zh-CN": "Plane 窗口不可用于恢复。",
  },
};

/** @type {Record<DesktopLocale, any>} */
export const desktopDialogs = {
  ru: {
    syncedPath: {
      title: "Синхронизируемая папка",
      message: "Выбранная папка синхронизируется с облаком",
      detail: "Файл может попасть на другие устройства и в облачные резервные копии. Храните действующие сессии и копии отдельно.",
      buttons: ["Выбрать другую папку", "Продолжить"],
    },
    sessionExport: {
      title: "Экспорт сессии Telegram",
      questionTdata: "Экспортировать действующую авторизацию в папку tdata для Telegram Desktop?",
      questionSession: "Экспортировать действующую авторизацию в файл .session для Telethon или Pyrogram?",
      detail: "Файл даёт полный доступ к выбранному аккаунту Telegram. Это независимая копия для другого клиента: храните её отдельно и не подключайтесь к одной сессии из двух клиентов одновременно.",
      cancel: "Отмена",
      confirm: "Экспортировать",
      filterSession: "Сессия Telethon или Pyrogram",
      filterTdata: "Архив tdata для Telegram Desktop",
    },
    backup: {
      title: "Резервная копия Plane",
      filter: "Резервная копия Plane",
      cancel: "Отмена",
      confirm: "Создать копию",
      includeSessions: "Включить сессии",
      includesProfiles: "профили и локальные метки Plane",
      includesCredentials: "API ID и API Hash",
      includesProxy: "настройки прокси",
      includesSessions: "действующие сессии Telegram",
      groupedMessage: "Создать зашифрованную резервную копию выбранных профилей ({{count}})?",
      singleMessage: "Создать зашифрованную резервную копию Plane?",
      detailGrouped: "Будут сохранены {{includes}} только для выбранных профилей ({{count}}). Это копия выбранных профилей, а не всей базы Plane. Копия шифруется паролем: без пароля восстановить её невозможно.",
      detailSingle: "Будут сохранены {{includes}}. Копия шифруется паролем: без пароля восстановить её невозможно.",
      sessionsTitle: "Сессии в резервной копии",
      sessionsGroupedMessage: "Включить действующие сессии выбранных аккаунтов ({{count}}) в резервную копию?",
      sessionsMessage: "Включить действующие сессии Telegram в резервную копию?",
      sessionsGroupedDetail: "Любой, у кого будет файл копии и пароль, сможет войти в выбранные аккаунты ({{count}}). Включайте сессии только при необходимости и храните копию отдельно.",
      sessionsDetail: "Любой, у кого будет файл копии и пароль, сможет войти в выбранные аккаунты. Включайте сессии только при необходимости и храните копию отдельно.",
    },
    restore: {
      title: "Восстановление Plane",
      filter: "Резервная копия Plane",
      message: "Заменить данные Plane данными из резервной копии?",
      detail: "Текущие профили, метки и настройки будут заменены. Перед заменой текущая база сохраняется отдельным файлом. Для восстановления нужен пароль копии; без него восстановление невозможно.",
      cancel: "Отмена",
      confirm: "Восстановить",
      detailApplied: "Резервная копия применена, но окно Plane не удалось обновить. Перезапустите Plane.",
      detailFallbackFailed: "Не удалось снова открыть хранилище. Разблокируйте Plane мастер-паролем.",
      detailUnchanged: "Текущая база Plane не изменена.",
    },
    diagnostics: {
      saveTitle: "Сохранить архив диагностики",
      filter: "Архив ZIP",
    },
  },
  en: {
    syncedPath: {
      title: "Synced folder",
      message: "The selected folder is synced with the cloud",
      detail: "The file may reach other devices and cloud backups. Keep active sessions and backups separate.",
      buttons: ["Choose another folder", "Continue"],
    },
    sessionExport: {
      title: "Export Telegram session",
      questionTdata: "Export the active authorization to a tdata folder for Telegram Desktop?",
      questionSession: "Export the active authorization to a .session file for Telethon or Pyrogram?",
      detail: "The file grants full access to the selected Telegram account. It is an independent copy for another client: keep it separate and do not use the same session in two clients at once.",
      cancel: "Cancel",
      confirm: "Export",
      filterSession: "Telethon or Pyrogram session",
      filterTdata: "tdata archive for Telegram Desktop",
    },
    backup: {
      title: "Plane backup",
      filter: "Plane backup",
      cancel: "Cancel",
      confirm: "Create backup",
      includeSessions: "Include sessions",
      includesProfiles: "Plane profiles and local labels",
      includesCredentials: "API ID and API Hash",
      includesProxy: "proxy settings",
      includesSessions: "active Telegram sessions",
      groupedMessage: "Create an encrypted backup of the selected profiles ({{count}})?",
      singleMessage: "Create an encrypted Plane backup?",
      detailGrouped: "The backup will store {{includes}} for the selected profiles only ({{count}}). This is a copy of the selected profiles, not the entire Plane database. The copy is encrypted with a password: it cannot be restored without it.",
      detailSingle: "The backup will store {{includes}}. The copy is encrypted with a password: it cannot be restored without it.",
      sessionsTitle: "Sessions in the backup",
      sessionsGroupedMessage: "Include active sessions of the selected accounts ({{count}}) in the backup?",
      sessionsMessage: "Include active Telegram sessions in the backup?",
      sessionsGroupedDetail: "Anyone with the backup file and password can sign in to the selected accounts ({{count}}). Include sessions only when necessary and keep the backup separate.",
      sessionsDetail: "Anyone with the backup file and password can sign in to the selected accounts. Include sessions only when necessary and keep the backup separate.",
    },
    restore: {
      title: "Restore Plane",
      filter: "Plane backup",
      message: "Replace Plane data with the data from the backup?",
      detail: "Current profiles, labels and settings will be replaced. Before replacement, the current database is saved as a separate file. Restoring requires the backup password; without it, restoration is impossible.",
      cancel: "Cancel",
      confirm: "Restore",
      detailApplied: "The backup was applied, but the Plane window could not be refreshed. Restart Plane.",
      detailFallbackFailed: "Could not reopen the vault. Unlock Plane with your master password.",
      detailUnchanged: "The current Plane database was not changed.",
    },
    diagnostics: {
      saveTitle: "Save diagnostics archive",
      filter: "ZIP archive",
    },
  },
  es: {
    syncedPath: {
      title: "Carpeta sincronizada",
      message: "La carpeta seleccionada se sincroniza con la nube",
      detail: "El archivo puede llegar a otros dispositivos y a copias de seguridad en la nube. Guarda las sesiones activas y las copias por separado.",
      buttons: ["Elegir otra carpeta", "Continuar"],
    },
    sessionExport: {
      title: "Exportar sesión de Telegram",
      questionTdata: "¿Exportar la autorización activa a una carpeta tdata para Telegram Desktop?",
      questionSession: "¿Exportar la autorización activa a un archivo .session para Telethon o Pyrogram?",
      detail: "El archivo da acceso completo a la cuenta de Telegram seleccionada. Es una copia independiente para otro cliente: guárdala por separado y no uses la misma sesión en dos clientes a la vez.",
      cancel: "Cancelar",
      confirm: "Exportar",
      filterSession: "Sesión de Telethon o Pyrogram",
      filterTdata: "Archivo tdata para Telegram Desktop",
    },
    backup: {
      title: "Copia de seguridad de Plane",
      filter: "Copia de seguridad de Plane",
      cancel: "Cancelar",
      confirm: "Crear copia",
      includeSessions: "Incluir sesiones",
      includesProfiles: "perfiles y etiquetas locales de Plane",
      includesCredentials: "API ID y API Hash",
      includesProxy: "ajustes de proxy",
      includesSessions: "sesiones activas de Telegram",
      groupedMessage: "¿Crear una copia de seguridad cifrada de los perfiles seleccionados ({{count}})?",
      singleMessage: "¿Crear una copia de seguridad cifrada de Plane?",
      detailGrouped: "Se guardarán {{includes}} solo para los perfiles seleccionados ({{count}}). Es una copia de los perfiles seleccionados, no de toda la base de Plane. La copia se cifra con contraseña: sin ella no se puede restaurar.",
      detailSingle: "Se guardarán {{includes}}. La copia se cifra con contraseña: sin ella no se puede restaurar.",
      sessionsTitle: "Sesiones en la copia de seguridad",
      sessionsGroupedMessage: "¿Incluir las sesiones activas de las cuentas seleccionadas ({{count}}) en la copia de seguridad?",
      sessionsMessage: "¿Incluir las sesiones activas de Telegram en la copia de seguridad?",
      sessionsGroupedDetail: "Cualquiera que tenga el archivo de la copia y la contraseña podrá iniciar sesión en las cuentas seleccionadas ({{count}}). Incluye sesiones solo si es necesario y guarda la copia por separado.",
      sessionsDetail: "Cualquiera que tenga el archivo de la copia y la contraseña podrá iniciar sesión en las cuentas seleccionadas. Incluye sesiones solo si es necesario y guarda la copia por separado.",
    },
    restore: {
      title: "Restaurar Plane",
      filter: "Copia de seguridad de Plane",
      message: "¿Reemplazar los datos de Plane con los datos de la copia de seguridad?",
      detail: "Los perfiles, etiquetas y ajustes actuales se reemplazarán. Antes de reemplazar, la base actual se guarda en un archivo aparte. La restauración requiere la contraseña de la copia; sin ella no es posible.",
      cancel: "Cancelar",
      confirm: "Restaurar",
      detailApplied: "La copia se aplicó, pero no se pudo actualizar la ventana de Plane. Reinicia Plane.",
      detailFallbackFailed: "No se pudo volver a abrir el almacén. Desbloquea Plane con tu contraseña maestra.",
      detailUnchanged: "La base actual de Plane no se modificó.",
    },
    diagnostics: {
      saveTitle: "Guardar archivo de diagnóstico",
      filter: "Archivo ZIP",
    },
  },
  "zh-CN": {
    syncedPath: {
      title: "同步文件夹",
      message: "所选文件夹与云端同步",
      detail: "文件可能会同步到其他设备和云端备份。请将有效会话和备份分开保存。",
      buttons: ["选择其他文件夹", "继续"],
    },
    sessionExport: {
      title: "导出 Telegram 会话",
      questionTdata: "将当前授权导出到 Telegram Desktop 的 tdata 文件夹？",
      questionSession: "将当前授权导出为 Telethon 或 Pyrogram 的 .session 文件？",
      detail: "该文件可完全访问所选的 Telegram 账号。它是供其他客户端使用的独立副本：请单独保存，不要同时在两个客户端中使用同一会话。",
      cancel: "取消",
      confirm: "导出",
      filterSession: "Telethon 或 Pyrogram 会话",
      filterTdata: "Telegram Desktop 的 tdata 压缩包",
    },
    backup: {
      title: "Plane 备份",
      filter: "Plane 备份",
      cancel: "取消",
      confirm: "创建备份",
      includeSessions: "包含会话",
      includesProfiles: "Plane 配置和本地标签",
      includesCredentials: "API ID 和 API Hash",
      includesProxy: "代理设置",
      includesSessions: "有效的 Telegram 会话",
      groupedMessage: "为所选配置创建加密备份（{{count}}）？",
      singleMessage: "创建加密的 Plane 备份？",
      detailGrouped: "将为所选配置保存以下内容（{{count}}）：{{includes}}。这是所选配置的副本，而不是整个 Plane 数据库。副本使用密码加密：没有密码将无法恢复。",
      detailSingle: "将保存以下内容：{{includes}}。副本使用密码加密：没有密码将无法恢复。",
      sessionsTitle: "备份中的会话",
      sessionsGroupedMessage: "将所选账号的有效会话（{{count}}）包含在备份中？",
      sessionsMessage: "将有效的 Telegram 会话包含在备份中？",
      sessionsGroupedDetail: "任何拥有备份文件和密码的人都可以登录所选账号（{{count}}）。仅在必要时包含会话，并将备份单独保存。",
      sessionsDetail: "任何拥有备份文件和密码的人都可以登录所选账号。仅在必要时包含会话，并将备份单独保存。",
    },
    restore: {
      title: "恢复 Plane",
      filter: "Plane 备份",
      message: "用备份中的数据替换 Plane 数据？",
      detail: "当前的配置、标签和设置将被替换。替换前，当前数据库会另存为单独文件。恢复需要备份密码；没有密码将无法恢复。",
      cancel: "取消",
      confirm: "恢复",
      detailApplied: "备份已应用，但无法刷新 Plane 窗口。请重启 Plane。",
      detailFallbackFailed: "无法重新打开存储库。请使用主密码解锁 Plane。",
      detailUnchanged: "当前 Plane 数据库未更改。",
    },
    diagnostics: {
      saveTitle: "保存诊断归档",
      filter: "ZIP 归档",
    },
  },
};

/** @type {Array<DesktopLocale>} */
export { locales as desktopLocales };

/**
 * @param {string} locale
 * @returns {DesktopLocale}
 */
export function normalizeDesktopLocale(locale) {
  return locales.includes(/** @type {DesktopLocale} */ (locale)) ? /** @type {DesktopLocale} */ (locale) : "ru";
}

/**
 * @param {string} locale
 */
export function desktopTextFor(locale = "ru") {
  return desktopDialogs[normalizeDesktopLocale(locale)];
}

/**
 * @param {string} template
 * @param {Record<string, unknown>} [params]
 */
export function formatDesktopMessage(template, params = {}) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (match, key) =>
    Object.hasOwn(params, key) ? String(params[key]) : match);
}

/**
 * @param {string} code
 * @param {string} [locale]
 * @param {Record<string, unknown>} [params]
 */
export function desktopErrorFor(code, locale = "ru", params = {}) {
  const messages = desktopErrors[code];
  if (!messages) return "";
  return formatDesktopMessage(messages[normalizeDesktopLocale(locale)] ?? messages.ru, params);
}

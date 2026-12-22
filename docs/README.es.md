# Plane

[Русский](../README.md) · [English](README.en.md) · Español · [简体中文](README.zh-CN.md)

Una aplicación local para gestionar tus cuentas de Telegram en Windows.

[Descargar Plane para Windows](https://github.com/Hjgyhfyh/Plane/releases/latest)

![Plane para Windows con cuentas de demostración](plane-desktop.png)

## Primeros pasos

1. Descarga y ejecuta `Plane-Setup-…-x64.exe` desde la última versión.
2. Crea una contraseña maestra de al menos 12 caracteres. Plane migrará las cuentas y los ajustes existentes. En una instalación nueva, introduce el API ID y el API Hash. [Cómo obtener las claves de la API de Telegram](https://core.telegram.org/api/obtaining_api_id/)

El instalador incluye todas las dependencias. Abre el cuadro de actualizaciones para buscar una nueva versión, ver la última comprobación correcta o consultar el historial. Para actualizar, abre la página oficial de GitHub Releases desde ese cuadro y ejecuta el instalador cuando hayan terminado las operaciones en curso.

## Gestionar cuentas

- Inicia sesión con un código de Telegram o arrastra archivos `.session`, carpetas `tdata` y archivos ZIP a la ventana. Puedes mezclar formatos en una sola importación.
- Busca por nombre, usuario o ID, ordena por nombre, orden de importación o saldo de Stars, y filtra las cuentas con Premium.
- Consulta el número, la verificación en dos pasos, el saldo de Stars y el período de Premium. Plane muestra las fechas disponibles en Telegram. También puedes registrar una fecha de vencimiento para ver los días restantes.
- Abre la pestaña de códigos de inicio de sesión para ver los códigos recientes con su fecha y hora. La lista se actualiza cada 10 segundos mientras está abierta. Pulsa un código para copiarlo.
- Usa los controles de actualización para comprobar las sesiones guardadas. La lista y las fichas muestran datos locales. Plane conserva las pausas de Telegram tras reiniciar.
- Exporta una sesión de Telethon `.session` o un archivo ZIP con la carpeta `tdata` de Telegram Desktop.

Plane cifra los ajustes, los perfiles y las sesiones en `%LOCALAPPDATA%\Plane`. Para desbloquear el almacenamiento necesitas el perfil original de Windows y la contraseña maestra. Guarda las copias de sesión en un lugar seguro. [Conexiones en paralelo en Telegram](https://core.telegram.org/api/errors#406-not-acceptable)

## Desarrollo

Con Node.js 26 y npm, ejecuta `npm ci` y `npm run dev`. El desarrollo usa el directorio independiente `Plane-dev`. Para compilar en Windows x64 se necesitan Git, Python, Visual Studio Build Tools con C++ y el SDK de Windows. Ejecuta `npm ci --prefix desktop` y `npm run desktop:build`.

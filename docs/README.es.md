# Plane

[Русский](../README.md) · [English](README.en.md) · Español · [简体中文](README.zh-CN.md)

Una aplicación local para gestionar tus cuentas de Telegram en Windows.

[Descargar Plane para Windows](https://github.com/Hjgyhfyh/Plane/releases/latest)

![Plane para Windows con cuentas de demostración](plane-desktop.png)

## Primeros pasos

1. Descarga y ejecuta `Plane-Setup-…-x64.exe` desde la última versión.
2. Introduce el API ID y el API Hash al abrir Plane por primera vez. Se guardarán en tu equipo. Si ya usabas Plane, se conservarán tus cuentas y ajustes. [Cómo obtener las claves de la API de Telegram](https://core.telegram.org/api/obtaining_api_id/)

El instalador incluye todas las dependencias. Plane descarga en segundo plano las nuevas versiones publicadas en GitHub y aplica la actualización al cerrar la aplicación.

## Gestionar cuentas

- Inicia sesión con un código de Telegram o arrastra archivos `.session`, carpetas `tdata` y archivos ZIP a la ventana. Puedes mezclar formatos en una sola importación.
- Busca por nombre, usuario o ID, ordena por nombre, orden de importación o saldo de Stars, y filtra las cuentas con Premium.
- Consulta el número, la verificación en dos pasos, el saldo de Stars y el período de Premium. Plane muestra las fechas disponibles en Telegram. También puedes registrar una fecha de vencimiento para ver los días restantes.
- Abre la pestaña de códigos de inicio de sesión para ver los códigos recientes con su fecha y hora. La lista se actualiza cada 10 segundos mientras está abierta. Pulsa un código para copiarlo.
- Plane solicita a Telegram el perfil de cada cuenta para comprobar las sesiones guardadas. Si Telegram confirma que una sesión está inactiva, verás el motivo y podrás eliminarla desde la lista. Un fallo de conexión deja el estado sin verificar.
- Exporta una sesión de Telethon `.session` o un archivo ZIP con la carpeta `tdata` de Telegram Desktop.

Los ajustes y las sesiones se guardan en `%LOCALAPPDATA%\Plane`. Guarda las copias de sesión en un lugar seguro. Si varios clientes usan copias de la misma sesión, conéctate desde uno a la vez. [Conexiones en paralelo en Telegram](https://core.telegram.org/api/errors#406-not-acceptable)

## Desarrollo

Con Node.js 22.13+ y npm, ejecuta `npm ci` y `npm run dev`. Para generar el instalador de Windows x64, ejecuta `npm ci --prefix desktop` y `npm run desktop:build`. Los archivos resultantes aparecen en `release/`.

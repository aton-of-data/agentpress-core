# Studio, pantalla por pantalla

Una guía visual de Studio, la pantalla de administración de AgentPress, para quienes atienden a los
clientes todos los días. Cada sección muestra una pantalla, para qué sirve y qué se hace en ella. Las
reglas de versiones, roles y entrega están en [studio.md](../studio.md) (en inglés).

Otros idiomas: [English](../studio-guide.md) · [Português](../pt-BR/studio-guide.md)

Las imágenes muestran el cliente de ejemplo *Clínica Sorriso Vivo* (`blueprints/examples/clinica-sorriso.yaml`)
en una instalación local, con las respuestas de un modelo real (DeepSeek) a partir de la base de
conocimiento del cliente. Studio está en español; el contenido de ese cliente de ejemplo está en portugués, porque los
ejemplos no traen un cliente en español. Los nombres, correos y teléfonos son inventados. Las imágenes
se generan de nuevo en cada versión con `scripts/docs-screenshots.mjs`, así que una pantalla puede
verse un poco distinta en tu versión.

Las pantallas que llegaron en la 1.2.0 (roles, exportación de la auditoría, la etiqueta Enterprise, la
pestaña de auditoría del cliente) se tomaron en una instalación **sin clave Enterprise**, en modo
offline. Muestran el estado Community tal como es: los roles personalizados son solo de lectura, con un
aviso, y la exportación responde que la función es de la edición Enterprise. El
[Tutorial 5](tutorials/05-enterprise.md) muestra qué cambia con una clave. Las imágenes de *Con una clave Enterprise* se tomaron en otra
instalación, iniciada con una clave de demostración para un licenciatario inventado.

Studio está en `http://127.0.0.1:8787/press/studio/` en tu computadora, o en
`https://<tu-dominio>/press/studio/` cuando está publicado en internet. El selector de idioma en la
pantalla de acceso y en la barra lateral cambia entre Português, English y Español.

## Contenido

- [Entrar](#entrar) · [Clientes](#clientes)
- Un cliente: [Resumen](#resumen) · [Probar](#probar)
- Construir (con versión): [Agentes](#agentes) · [Reglas](#reglas) · [Apariencia y canales](#apariencia-y-canales)
- Datos (aplica al instante): [Conocimiento](#conocimiento) · [Plugins](#plugins)
- Operar: [Conversaciones](#conversaciones) · [Leads](#leads) · [Tablero](#tablero)
- Medir: [Ejecuciones](#ejecuciones) · [Observabilidad](#observabilidad)
- Configurar: [Personas](#personas) · [Límites](#límites) · [Versiones](#versiones) · [Auditoría del cliente](#auditoría-del-cliente)
- La red: [Plugins de la red](#plugins-de-la-red) · [Modelos y proveedores](#modelos-y-proveedores) · [Licencia y edición](#licencia-y-edición) · [Usuarios](#usuarios) · [Roles](#roles) · [Auditoría](#auditoría) · [Uso y costo](#uso-y-costo)
- [El chat público](#el-chat-público)

## Entrar

![Pantalla de acceso de Studio](../images/studio/es/login.webp)

Con una clave Enterprise:

![Pantalla de acceso con el botón de SSO (clave Enterprise)](../images/studio/es/login-ee.webp)

Entra con tu correo y contraseña. El primer administrador sale de `PRESS_ADMIN_EMAIL` y
`PRESS_ADMIN_PASSWORD` en el archivo `.env`. Un administrador crea a las demás personas en **Usuarios**.
Cada persona cambia su propia contraseña en **Mi contraseña**. La sesión dura 14 días.

Con la función Enterprise `sso` y el plugin `sso_oidc` configurado, aparece un segundo botón debajo de
**Iniciar sesión**, con el texto que elegiste (por defecto *SSO da empresa*). La imagen no tiene ese botón,
porque la instalación no tiene clave. El acceso con contraseña sigue disponible en ambos casos
([Tutorial 5](tutorials/05-enterprise.md#4-configurar-el-inicio-de-sesión-único)).

## Clientes

![La lista de clientes](../images/studio/es/clients.webp)

**Visión general** lista todos los clientes que puedes ver, con los mensajes del mes y el costo frente
al presupuesto. **Nuevo cliente** crea uno; **Importar blueprint** lo crea desde un archivo YAML. Aparece
un aviso cuando se alcanza el límite de proyectos de la edición (3 proyectos en Community; la imagen
muestra ese aviso). Un cliente pausado muestra la etiqueta *pausado*: sus canales no responden.

![La ventana Importar blueprint](../images/studio/es/import-blueprint.webp)

**Importar blueprint** abre un cuadro para el YAML. El archivo empieza con `format: 1`. Las claves
desconocidas se rechazan, con su ruta. Si el slug ya existe, el cliente se actualiza y se publica una
versión nueva ([Tutorial 3](../tutorials/03-first-blueprint.md), en inglés).

## Resumen

![El resumen de un cliente](../images/studio/es/summary.webp)

La primera pestaña de un cliente: si cada parte (agentes, reglas, apariencia, canales) está publicada,
quién recibe qué versión ahora, los mensajes del mes, el costo frente al presupuesto, el tiempo de
respuesta, el equipo de agentes y las últimas respuestas. El encabezado tiene el enlace al chat,
**Exportar YAML** (el cliente como blueprint) y **Pausar**.

![El blueprint exportado de un cliente](../images/studio/es/export-yaml.webp)

**Exportar YAML** muestra el cliente como blueprint, para copiar. Los secretos de los plugins no van en él.

## Probar

![Probando los agentes](../images/studio/es/try.webp)

Conversa con el cliente como lo haría un cliente final. Elige el borrador o cualquier versión, el canal
(*como sitio*) y el enrutamiento, o haz clic en una sugerencia. Cada respuesta muestra el agente que
respondió, las herramientas que usó, las llamadas al modelo, los tokens y el costo. Los mensajes
enviados al borrador cuentan como evidencia de prueba cuando envías la versión. **Comparar versiones**
hace la misma pregunta a dos versiones.

## Agentes

![Los agentes de un cliente](../images/studio/es/agents.webp)

La personalidad del cliente (quién es el asistente, el tono y las reglas fijas) y sus agentes. Cada
agente tiene una descripción, que el enrutador lee para elegirlo, instrucciones, un nivel de modelo y
las herramientas que puede usar.

Para cambiarlo: **Editar** abre un borrador solo de esta pestaña. Cambia el texto y haz clic en
**Publicar**. Con la revisión activada, el cambio espera en **Versiones** hasta que alguien lo apruebe.

## Reglas

![Las reglas de un cliente](../images/studio/es/rules.webp)

Reglas cortas que todo agente de este cliente debe seguir, una por línea (hasta 40), por ejemplo "Nunca
des un precio que no esté en la base de conocimiento". Entran en las instrucciones de los agentes
después de las reglas de la red, que aparecen debajo y valen para todos los clientes. Se editan y
publican como **Agentes**.

## Apariencia y canales

![Apariencia y canales](../images/studio/es/theme.webp)

Dos partes, cada una con su **Editar** y su versión. *Apariencia*: título, subtítulo, colores, modo
claro u oscuro y texto de bienvenida del chat, y **Editar correos** para el aspecto de los correos.
*Canales*: cuáles están activos (sitio, WhatsApp) y el código para poner el chat en un sitio web, un
`<iframe>` que copias desde aquí.

## Conocimiento

![La base de conocimiento](../images/studio/es/knowledge.webp)

Los documentos de los que los agentes sacan las respuestas, agrupados en colecciones. Hay tres formas
de agregarlos: **+ Texto**, arrastrar archivos a la página o **Enviar archivo** (`.pdf .docx .txt .md
.csv .json .html`, hasta 10 MB cada uno; un PDF escaneado necesita OCR antes), o **Importar URL** (una
página, o hasta 25 páginas de la misma sección de un sitio).

*Fuentes externas* conectan un índice que ya tienes (Azure AI Search, Bedrock, Elasticsearch,
Pinecone, Vertex AI Search y otros), mediante sus plugins. El *Asistente de conocimiento*, a la
derecha, organiza colecciones, importa páginas y prueba preguntas reales contigo. Guardar aplica al
instante: el conocimiento no tiene versión. La línea de arriba dice si la búsqueda es semántica o solo
por palabras.

## Plugins

![Los plugins de un cliente](../images/studio/es/plugins.webp)

Las capacidades que usa este cliente: calculadora, WhatsApp, filtro de contenido, captura de leads,
derivación a una persona, reuniones, calendarios y otras. Cada tarjeta dice qué hace el plugin y a qué
puede acceder. Actívalo o desactívalo, elige qué agentes pueden usar sus herramientas (*Usado por*) y
abre *Configuración*. Los campos secretos (claves de API de otros servicios) no se vuelven a mostrar.
**Conectar** vincula una cuenta, como Google Calendar. Guardar aplica al instante, solo para este cliente.

## Conversaciones

![La bandeja de conversaciones](../images/studio/es/conversations.webp)

Todas las conversaciones de todos los canales, de la más nueva a la más antigua. Abre una para leerla,
con el agente que escribió cada respuesta. **Tomar la conversación** detiene al bot; escribe en
*Responder como agente humano* y haz clic en **Enviar**: la respuesta llega al cliente por el mismo
canal. **Devolver al bot** la devuelve. La etiqueta junto al nombre dice quién responde ahora (*bot* o
una persona).

## Leads

![Los leads de un cliente](../images/studio/es/leads.webp)

Los contactos que reunieron los agentes, con el interés y el origen de cada uno. **Agregar contacto** e
**Importar CSV** suman los tuyos. **quitar** saca a la persona de todas las listas: ningún agente le
vuelve a escribir hasta que alguien la restaure. Quien pide no ser contactado se quita de la misma forma.

## Tablero

![El tablero](../images/studio/es/board.webp)

Trabajo para los agentes, en tarjetas: **Por hacer**, **En curso**, **En espera**, **Hecho** y
**Falló**. **Nueva tarjeta** indica un agente y una descripción. Una tarjeta en **Por hacer** se ejecuta
sola; el agente informa en la tarjeta y la mueve. El tablero necesita el plugin kanban activo para el
cliente. Con el plugin de reuniones, cada lead se vuelve una tarjeta que el agente trabaja por correo
([studio.md](../studio.md#the-sdr-agent)).

## Ejecuciones

![La lista de ejecuciones](../images/studio/es/runs.webp)

Una línea por respuesta: cuándo, canal, versión (*rascunho* es el borrador, desde **Probar**), agente,
cómo se enrutó, herramientas usadas, llamadas al modelo, tokens (y cuántos vinieron de la caché),
costo, tiempo hasta el primer token y total, y estado. **trace** abre la traza completa de esa respuesta.

## Observabilidad

![La observabilidad de un cliente](../images/studio/es/observability.webp)

Un panel de un período (24 horas por defecto): mensajes, errores, tiempo de respuesta (p50 y p95),
llamadas al modelo, herramientas y costo, con gráficos. *Eventos y logs* tiene la traza de cada
respuesta: cómo se enrutó el mensaje, cada llamada al modelo y cada herramienta, con los tiempos. Ábrela
cuando una respuesta esté mal y necesites saber por qué. Qué se guarda, y por cuánto tiempo:
[observability.md](../observability.md) (en inglés).

## Personas

![Las personas de un cliente](../images/studio/es/people.webp)

Quién trabaja en este cliente y con qué rol: *Dueño*, *Editor*, *Agente humano* o *Lector*. **Invitar y
generar enlace** crea a la persona y un enlace para enviarle; con él define su contraseña. *Lo que puede
hacer cada rol* aparece a la derecha, y en [studio.md](../studio.md#roles).

## Límites

![Los límites de un cliente](../images/studio/es/limits.webp)

Los límites del cliente, que solo pueden ser más estrictos que los de la red: presupuesto mensual
(pasado ese monto, el bot responde con un mensaje fijo sin llamar al modelo), llamadas al modelo por
respuesta (*Pasos por mensaje*), modelos permitidos, esfuerzo de razonamiento, y herramientas y plugins
bloqueados. *Lo que rige ahora*, a la derecha, muestra el resultado de los límites de la red y del
cliente juntos, incluido cómo se publican las versiones.

## Versiones

![Las versiones de un cliente](../images/studio/es/versions.webp)

Tres contadores arriba: cambios sin publicar, versiones esperando aprobación y lo que está en vivo.
*Cómo publica este cliente* dice si una versión necesita aprobación y quién la recibe (**Cambiar**
define la revisión y la **Entrega automática**: alfa, beta o estable). *Quién recibe qué ahora* muestra
la porción de clientes de cada versión, con mensajes, tasa de error, tiempo de respuesta y costo.
*Historial* lista todas las versiones: quien aprueba abre una en **Detalles**, la prueba en **Probar** y
la aprueba o rechaza. Volver a una versión estable anterior es un clic.

## Auditoría del cliente

![La pestaña de auditoría de un cliente](../images/studio/es/tenant-audit.webp)

El mismo registro encadenado de la [Auditoría](#auditoría), solo de este cliente: publicaciones,
aprobaciones, cambios de conocimiento y de plugins, leads y tarjetas. La pestaña pide el permiso
`audit.read`. **Exportar CSV** y **Exportar JSONL** descargan estas filas y piden la función Enterprise
`audit_export` (ver [Auditoría](#auditoría)).

## Plugins de la red

![Plugins de toda la red](../images/studio/es/global-plugins.webp)

**Configuración de la red**, al pie de la barra lateral, reúne lo que vale para todos los clientes.
Aquí, cada plugin tiene un estado para toda la red (disponible, activo por defecto, obligatorio o
bloqueado), muestra cuántos clientes lo usan y tiene la configuración de la red, como una app OAuth.
Cambiar el valor por defecto no cambia a los clientes que ya decidieron.

![La tarjeta del plugin de SSO con la etiqueta Enterprise](../images/studio/es/global-plugins-sso.webp)

Con una clave Enterprise:

![La tarjeta del plugin de SSO con los ajustes guardados (clave Enterprise)](../images/studio/es/global-plugins-sso-ee.webp)

Un plugin que depende de una función de pago lleva la etiqueta **Enterprise**. Sin la función, la
tarjeta dice *requiere la edición Enterprise* y el selector de estado queda desactivado. En la imagen es
`sso_oidc`, porque la instalación no tiene clave.

## Modelos y proveedores

![Modelos y proveedores](../images/studio/es/global-models.webp)

Qué proveedores de IA tienen clave, los modelos de cada uno y su precio. Un proveedor se activa
poniendo su clave en `.env` y reiniciando: la pantalla muestra el nombre de la variable. En modo
offline ninguno tiene clave y las respuestas citan la base de conocimiento.

## Licencia y edición

![Licencia y edición](../images/studio/es/global-license.webp)

Con una clave Enterprise:

![Licencia y edición con una clave Enterprise](../images/studio/es/global-license-ee.webp)

La edición (Community, sin clave), el uso de proyectos y agentes frente a sus límites, y las funciones
que habilita (por ejemplo *Inicio de sesión único (SSO)*, *Roles personalizados* y *Exportación de la
auditoría*, cada una *incluida* o *no incluida*). Un administrador pega la clave en el cuadro de la clave y hace
clic en **Guardar clave**. Una clave que falla muestra el motivo: por ejemplo, sin la clave pública del
proveedor toda clave se rechaza. **Quitar clave** vuelve a Community. Una clave en `PRESS_LICENSE_KEY`
vale más que la guardada aquí. Ver [editions.md](../editions.md) (en inglés) y el
[Tutorial 5](tutorials/05-enterprise.md#2-instalar-la-clave).

## Usuarios

![Los usuarios de la red](../images/studio/es/global-users.webp)

Todas las personas con acceso y su rol en la red (administrador de la plataforma, gestor de la agencia,
auditor). Crea un usuario, envía un enlace de invitación o define una contraseña.

## Roles

![La pantalla Roles](../images/studio/es/global-roles.webp)

Con una clave Enterprise:

![La pantalla Roles con un rol personalizado en edición (clave Enterprise)](../images/studio/es/global-roles-ee.webp)

Qué puede hacer cada persona: los roles de la red y los roles de cliente que ya vienen, con sus
permisos, y debajo los *Roles personalizados*. Los roles personalizados son una función Enterprise. Sin
la clave, la pantalla muestra el aviso *Los roles personalizados son de la edición Enterprise* y la
lista es solo de lectura, como en la imagen. Con la función aparecen **Añadir rol** y **Guardar
roles**: das a cada rol un identificador, un nombre, un alcance (*Cliente* o *Red*) y permisos, y luego
lo asignas a personas en **Usuarios** o en la pestaña **Personas** de un cliente
([Tutorial 5](tutorials/05-enterprise.md#5-crear-un-rol-personalizado)).

## Auditoría

![El registro de auditoría](../images/studio/es/global-audit.webp)

Con una clave Enterprise:

![El registro de auditoría tras una exportación CSV, con la entrada audit.export (clave Enterprise)](../images/studio/es/global-audit-ee.webp)

Quién hizo qué y cuándo: accesos, publicaciones, aprobaciones, reversiones, cambios de conocimiento y
de plugins. Los registros están encadenados y Studio verifica la cadena (*cadena íntegra*, arriba a la
derecha).

![Exportación de la auditoría sin la función Enterprise](../images/studio/es/global-audit-export.webp)

**Exportar CSV** y **Exportar JSONL** descargan el registro. La exportación es una función Enterprise
(`audit_export`). En la imagen la instalación no tiene clave, así que el clic muestra un aviso y no
descarga nada. Con la función, el navegador guarda `auditoria.csv` o `auditoria.jsonl`.

## Uso y costo

![Uso y costo de la red](../images/studio/es/global-usage.webp)

Mensajes, llamadas al modelo, tokens de entrada (y de la caché), tokens de salida, costo y tiempo medio
por cliente en el mes, con los precios usados en el cálculo debajo de la tabla.

## El chat público

![La página pública del chat](../images/studio/es/chat.webp)

Con una clave Enterprise:

![El chat público sin la marca de la plataforma, de un cliente con hide_branding (clave Enterprise)](../images/studio/es/chat-ee.webp)

Lo que ve el cliente final en `/c/<cliente>`. Su aspecto viene de **Apariencia y canales**. Cuando la
plataforma esté publicada en internet, enlaza esta página o incrústala en un sitio con un `<iframe>`
([configuración con un agente de IA](ai-assisted-setup.md#límites)).

# GolBolivia Live — PES-style Broadcast Overlay

Primera entrega del radar táctico para transmisiones de cámara broadcast. Es un módulo web independiente: no modifica el reproductor, los eventos, ESPN ni el panel existente.

## URLs

- Control del operador: `/pes-overlay/`
- Fuente transparente para OBS: `/pes-overlay/?view=overlay`

## Configuración en OBS

1. Añade una fuente **Navegador (Browser Source)**.
2. URL: `https://TU-DOMINIO/pes-overlay/?view=overlay`
3. Resolución sugerida: 1920 × 1080.
4. Activa **Refresh browser when scene becomes active** si necesitas reiniciar el overlay.
5. Abre el panel de control en el navegador de un segundo monitor o teléfono, usando exactamente el mismo dominio.
6. Arrastra los jugadores y el balón sobre el campo del panel. Selecciona un jugador para mostrarlo como poseedor. Cambia posesión, marcador y minuto desde el panel.

## Sincronización

El control y la fuente OBS comparten estado mediante `BroadcastChannel` y una copia local en `localStorage`. Por eso ambos deben abrirse en el mismo navegador/perfil y origen (dominio + protocolo + puerto). Para operar desde otro dispositivo o navegador se requiere una capa de sincronización autenticada en servidor; no se habilita escritura pública en Firestore.

## Alcance de esta entrega

- Radar 2D con 22 jugadores y balón, arrastrables.
- Selección del jugador en posesión, cambio de equipo con posesión y atajos de flechas.
- Marcador, nombres, minuto y adición editables.
- Overlay transparente y adaptable para OBS.
- No requiere plugin nativo de OBS ni dependencias adicionales.

## Seguimiento híbrido con cámara broadcast

Esta versión implementa la parte de operador humano (human-in-the-loop). No afirma detectar automáticamente jugadores o balón desde el vídeo: en una cámara televisiva con paneos, zoom y cortes, el seguimiento necesita calibración y correcciones frecuentes. La integración de visión artificial será una etapa posterior, con detección/tracking en un servicio separado y confirmación manual antes de publicar cambios en pantalla.

## Próximas etapas

1. Persistencia autenticada por partido y control remoto entre dispositivos.
2. Perfil de equipos, dorsales, escudos y formaciones.
3. Servicio opcional de visión artificial para proponer posiciones y poseedor, con confirmación del operador.
4. Eventos animados: gol, tarjeta, sustitución y estadísticas.

El diseño es original y está inspirado en interfaces de retransmisión deportiva; no utiliza logotipos ni recursos de PES/Konami.

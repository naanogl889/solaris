# SOLARIS — El mapa del sol

SOLARIS es un visor geoespacial para explorar cómo incide el sol y cómo se proyectan las sombras en espacios urbanos. La primera zona de trabajo es Sevilla; la arquitectura se prepara para ampliar la cobertura al resto de España.

## Estado actual

**Fase 0.4.13 — Punto azul fijo en su sitio (2027-01-02).** Javier: el punto de su ubicación se movía al mover el mapa. Causa: el billboard usaba `RELATIVE_TO_GROUND`, que en Cesium pega al elipsoide/terreno del globo, no a la malla fotorrealista de Google; el punto quedaba 10-20 m bajo la casa/calle real y, con el depth test desactivado, se veía a través de los edificios desplazándose por parallax al panear/girar/inclinar. Ahora la altura de la superficie bajo la ubicación se muestrea una vez por coordenada (`clampToHeightMostDetailed`, con reintentos mientras cargan las teselas y caché) y punto y halo van en posición absoluta a esa altura (+0,2/+0,15 m), coste cero por frame. Medido en harness de proyección perspectiva (390×844, superficie a 16 m): antes el punto caía a 26 px de su sitio real inclinado a 300 m, 63 px a 150 m y 120 px a 80 m; ahora 0,4 / 0,9 / 1,8 px. En el sustituto MapLibre el punto ya era una capa círculo GeoJSON anclada a coordenadas, sin cambios. De paso, los marcadores fijados antes de que Cesium cargara se sincronizan al estar listo el visor.

**Fase 0.4.12 — Fluidez en iPhone: fuera tirones y popping (2027-01-02).** Javier envió vídeo de su iPhone: el mapa iba a tirones al inclinar/girar/acercar y el detalle aparecía de golpe al parar; el halo de ubicación era una elipse azul enorme sobre las casas. Causas y arreglo, todo en móvil (escritorio igual): las sombras dinámicas obligaban a dibujar la malla dos veces por frame (shadow map + escena) pese a que la textura de Google ya trae las sombras cocidas → apagadas en móvil, aspecto día/noche intacto vía shader; HDR (render targets 16 bits + pase extra) y MSAA a pantalla completa → apagados en móvil; resolución 1,25 → 1 (canvas 390×844: 514 k → 329 k píxeles/frame, −36 %); la brújula actualizaba React con setState en cada cambio de cámara (re-render por frame al girar) → actualización imperativa por ref, cero re-renders; `skipLevelOfDetail` + `cullRequestsWhileMoving` hacían que en movimiento no cargara detalle y al parar apareciera todo de golpe → detalle progresivo también moviendo, foveado (centro nítido, periferia ligera), caché de teselas 256→512 MB para no recargar al volver, y el presupuesto ahorrado se gasta en detalle (SSE 32→20). Halo de ubicación acotado a 22 m de radio, más transparente y sin drapeado sobre tejados. Movilidad aprobada intacta. Límite honesto: los fps reales solo se confirman en el iPhone de Javier tras desplegar; en el harness local (SwiftShader) los tiempos absolutos no representan al teléfono.

**Fase 0.4.11 — Inclinación con el punto entre dedos fijo (2027-01-02).** Javier: al inclinar con dos dedos sobre su casa, el mapa se desplazaba; el punto entre dedos no se tiene que mover. Causa medida: el ancla del gesto era el punto del elipsoide (altura 0) bajo el punto medio, así que el ancla matemática quedaba fija en pantalla (0,0 px) pero la casa, sobre la malla, se movía por parallax: tejado a 15 m, inclinando de −48° a −16°, 16 px a 500 m de distancia, 61 px a 150 m y 26 px con el punto alto en pantalla (donde además la cámara acababa bajo el suelo, −8 m). Ahora el ancla de dos dedos es la superficie visible bajo el punto medio (un único `pickPosition` al empezar el gesto, nunca por movimiento; respaldo elipsoide si hay cielo/globo/fondo lejano, y si se ancla en el centro el ancla en pantalla es el centro, sin salto en el primer frame), la componente vertical conjunta es solo inclinación con cero paneo, y hay techo de pitch según la altura del ancla en pantalla para que la cámara no se meta bajo la malla con el punto fijo (con el ancla en el centro no recorta: −16° igual). Medido tras el cambio en harness con matemática Cesium real: punto entre dedos 0,0 px en centro, arriba, abajo y esquina, cerca (150 m) y lejos (3 km), inclinando arriba y abajo y combinado con zoom y giro; con el punto alto en pantalla el pitch se queda en −18° y la cámara a 24 m sobre el suelo en vez de −8 m. Zoom/giro simultáneos y paneo horizontal intactos.

**Fase 0.4.10 — Auditoría de interacción contra Google Maps (2027-01-02).** Revisión exhaustiva gesto a gesto (harness con matemática Cesium real y gestos sintéticos medidos) y corrección de todo lo que difería: brújula en Cesium (solo visible girado, toque vuelve al norte orbitando el centro; MapLibre ya la tenía), zoom a una mano (doble toque + arrastrar vertical), el doble toque ya no selecciona punto ni abre el panel (toque diferido 240 ms en ambos mapas), pulsación larga comprueba el punto, los vuelos de búsqueda/ubicación se interrumpen al tocar el mapa, rueda/trackpad con zoom proporcional hacia el cursor (antes controles nativos a saltos, ahora desactivados), botón derecho/Ctrl girar-inclinar, teclado (flechas, +/−, 0 norte), botones +/− en escritorio, pick de marcadores con tolerancia 28 px y tocar el punto azul ya no abre el comprobador, «mi ubicación» y terraza conservan zoom/orientación acotados en vez de resetear, e inercia de un dedo en espacio suelo (m/s) con velocidad por regresión. Medido: paneo diagonal ancla 0,0 px, doble toque distancia ×0,500 sin toque, zoom una mano 100 px ×0,638, rueda ancla en el cursor 0,0 px, brújula 70°→0,0°, transición 2→1 dedos salto 0,00 m, límites 40 m–32 Mm sin rebote, flick 1.667 px/s deriva ~530 m frenando. Queda distinto a propósito: inclinación máxima algo mayor que Google y sin escala gráfica ni modo brújula de navegación.

**Fase 0.4.9 — Dos dedos simultáneos como Google Maps (2027-01-02).** Javier envió un vídeo de Google Maps en su iPhone: pinza, paneo, giro e inclinación todo mezclado en el mismo gesto de dos dedos, sin que un modo bloquee a los demás. El bloqueo de modo de la 0.4.8 era lo que seguía sintiéndose distinto: medido con gestos combinados sintéticos, en zoom+giro+inclinación+paneo a la vez solo ganaba el zoom (rumbo 0° y pitch intactos) y al pasar de inclinar a pinza+giro sin soltar se perdían la pinza y el giro. Ahora el gesto se descompone cada frame sin clasificar: zoom por distancia entre dedos (1:1), giro por ángulo entre dedos (1:1, libre 360°), inclinación por desplazamiento vertical conjunto (arriba 3D, abajo cenital) y paneo por desplazamiento horizontal del punto medio, todo aplicado a la vez orbitando sobre el ancla, con deadband mínima con acumulación contra el ruido (sin perder recorrido) e inercia de dos dedos al soltar (paneo/zoom/giro/inclinación frenan exponencialmente). Paneo de un dedo y pinza pura intactos. Medido tras el cambio: combinado zoom ×2,5 + giro 40° + inclinación 80 px + paneo 40 px → rumbo −40,0°, pitch −38,0° y distancia ×0,401 exactos; transición inclinar→pinza+giro→inclinar sin soltar → rumbo −30,0°, pitch −76,5°, distancia ×0,500; giro 360° con zoom exacto; movimiento lento y ruido ±1 px sin deriva.

**Fase 0.4.8 — Giro e inclinación con dos dedos (2027-01-02).** El paneo y la pinza ya iban bien; fallaba girar/inclinar. Causas medidas con gestos sintéticos: la inclinación iba al revés (arriba aplanaba), exigía 28 px con la pinza casi perfecta, el centro seguía a los dedos (deriva 160 px) y la distancia cambiaba ×0,76–1,20 sin pedir zoom; girar cerrando la pinza un 15 % alejaba ×1,18. Además los eventos llegan dedo a dedo y el estado intermedio parece un giro. Ahora el gesto de dos dedos se procesa una vez por frame y se clasifica pronto (zoom/giro/inclinación/combinado) con bloqueo de modo, órbita sobre el ancla sin zoom parásito, giro 1:1 con el ángulo entre dedos e inclinación proporcional (~0,28°/px, arriba 3D y abajo cenital). Medido: giro de 40° → rumbo −40,0° exacto, inclinación de 80 px → +22,0°, distancia ×1,000 y deriva del centro 0,0 px en todos los gestos; pinza ×2 → ×0,500 y pinza+giro combinados exactos.

**Fase 0.4.7 — Movimiento medido tipo Google Maps (2027-01-02).** Javier seguía notando mal el movimiento, así que se midió con gestos sintéticos en harness Cesium antes/después. Causa raíz: el paneo hacía `scene.pickPosition()` en cada `pointermove` (render de picking + lectura GPU por evento, anclando en tejados según el dedo) y la calidad dinámica cambiaba resolución/detalle al empezar cada gesto (redimensionar canvas + recargar teselas = tirón). Nuevo motor en `lib/cesium-gestures.ts`: paneo 1:1 por plano tangente matemático sin tocar la GPU, pinza 1:1 calculada desde la foto inicial del gesto (antes ratio^1,7 mezclada con giro/inclinación: separando los dedos ×3,1 acercaba ×7 y derivaba), giro/inclinación solo con gesto claro, inercia por velocidad real px/s, doble toque animado, arrastrar el globo rota la Tierra. Calidad constante (resolución y SSE fijos, sin SSE dinámico/foveado que hacía «respirar» la malla). Medido: coste por `pointermove` de ~700 ms a ~0,3 ms en harness SwiftShader (absoluto inflado, relativo real); error de ancla de paneo y pinza a 0,0 px (antes 3,9 y 7,7 px de media, saltos de 3,7 px) sin deriva de rumbo/inclinación y distancia final exacta a la de Google Maps.

**Fase 0.4.6 — Fluidez Google Maps, globo terráqueo, zoom proporcional y marcadores (2027-01-02).**

- **Fluidez**: la luz día/noche pasa del filtro CSS + velo con mezcla (repintado de pantalla entera por frame) a un shader de postproceso en GPU; calidad dinámica (resolución 0,85 y detalle de teselas menor durante el gesto, nítido al parar, techo adaptativo según fps); bucle de render propio que se duerme en reposo; sombras móviles sin suavizado PCF, apagadas de noche y a gran altura; teselas con salto de niveles de detalle y caché contenida; MapLibre ya no se inicializa debajo de Cesium (sustituto perezoso, se crea al apagar la vista fotorrealista centrado donde estabas).
- **Globo terráqueo**: alejar hasta ver la bola del mundo completa en Cesium (globo Natural Earth con luz solar a gran altura; malla Google a ras de suelo) y minZoom mundial en MapLibre.
- **Zoom proporcional**: pinza propia tipo Google Maps (zoom según distancia entre dedos, amplificado; giro e inclinación con dos dedos), rueda más sensible y doble toque al doble; de calle a globo en pocas pinzas.
- **Marcadores**: terrazas amarillas/azules, punto de ubicación azul y pin rojo con borde blanco, sombra y tamaño legible en ambos mapas, anclados sin flotar.
- **Panel móvil a pantalla completa**: el CTA «Toca para buscar una terraza al sol» abre el desplegable ocupando toda la pantalla (ya no busca directamente); localización, fecha/hora y Encuentra una terraza caben sin scroll en 390×844 y 360×800, y la búsqueda se lanza desde el botón del panel.
- **Búsqueda a máximo zoom**: al elegir un resultado vuela lo más cerca posible viendo el pin (Cesium 150 m, MapLibre zoom 19,6), manteniendo la tarjeta.

**Fase 0.4.5 — Movilidad Google Maps, luz día/noche y pin rojo de búsqueda (2027-01-02).**

Auditoría móvil de la vista fotorrealista a petición de Javier:

- **Movilidad tipo Google Maps**: un dedo desplaza el mapa anclado al suelo (antes Cesium orbitaba alrededor del centro y costaba moverse), pinza acerca/aleja e inclina, doble toque acerca al punto, inercia suave al soltar y render continuo (sin tirones de `requestRenderMode`).
- **Punto de ubicación fijo**: pegado al suelo de la malla con halo de precisión GPS; antes flotaba a 20 m y parecía moverse con el mapa por parallax. Marcadores de terrazas también anclados (2 m).
- **Luz según la hora**: de noche la malla se oscurece de verdad (exposición HDR + filtro de brillo; su textura no responde a la luz de la escena y se quedaba como de día), amanecer/atardecer cálidos anaranjados (atmósfera, niebla y velo cálido), día claro. Sincronizado con la barra de hora.
- **Pin rojo de búsqueda**: al elegir un bar/calle/lugar del buscador, pin estilo Google Maps en las coordenadas exactas en ambos mapas, con tarjeta al llegar y al tocarlo (nombre, dirección, sol/sombra a la hora elegida y «Abrir en Google Maps» por coordenadas). Cerrar la tarjeta no borra el pin.

**Fase 0.4.4 — Vista fotorrealista Cesium/Google como mapa principal (2027-01-02).**

Javier vio Solana (CesiumJS + Google Photorealistic 3D Tiles) y pidió ese mapa como principal, con el actual de sustituto, sin pagar:

- **Mapa principal fotorrealista**: con token de Cesium ion, al abrir manda la malla 3D real de Google (edificios, tejados y árboles con foto) servida por Cesium ion, con sombras reales según la fecha y hora elegidas (reloj y sol de Cesium), cielo/atmósfera, marcadores de terrazas, marcador de ubicación, toque para comprobar punto y controles táctiles. Interruptor «Vista fotorrealista» en Capas para volver al sustituto cuando quiera.
- **Sustituto automático**: sin token, si la carga falla o si se agota la cuota gratuita, Solaris se queda con el mapa MapLibre/OpenStreetMap de siempre y muestra un aviso claro; nada se rompe. Cesium se carga de forma diferida: sin activar la vista ni se descarga.
- **Activarlo (único paso de Javier, gratis)**: 1) cuenta Community en https://cesium.com/ion/ (uso personal no comercial; incluye Google Photorealistic 3D Tiles con 1.000 sesiones/mes, cada sesión ≈ 3 h de navegación); 2) en Access Tokens crear un token y restringirlo al dominio de Vercel; 3) en Vercel → Settings → Environment Variables añadir `NEXT_PUBLIC_CESIUM_ION_TOKEN` con ese token y redeploy. Detalle en `.env.example` y `lib/cesium-config.ts`.
- Rendimiento móvil: resolución limitada, sombras 1024 en móvil, render solo cuando algo cambia (`requestRenderMode`) y error de pantalla de la malla algo mayor en móvil. Atribución Cesium/Google visible en la vista.

**Fase 0.4.3 — Buscador de terrazas al sol restaurado (2027-01-02).**

A petición de Javier se restaura, sobre la interfaz simplificada de la Fase 0.4.2 y sin pisarla, la función anterior de buscar terrazas al sol que vivía en el commit `a3c1b41` de la rama `origin/ai/shadow-height-quality-2026-12-28` (151 commits por delante de la base común `f5e4b59`; de esa rama se porta lo enumerado abajo, no su interfaz antigua completa):

- **Terrazas protagonista en el panel**: tras ubicación (01) y fecha/hora (02), la sección 03 «Encuentra una terraza» (`components/terrace-finder.tsx` + `POST /api/terraces`) busca bares/cafeterías/restaurantes con mesas exteriores por sol, sombra o cualquiera, radio 500 m–2 km y momento «ahora» o el día/hora del visor, centrada en la zona visible del mapa. Debajo, pequeño, queda el comprobador 04 «¿Da el sol aquí?». Al obtener resultados el panel móvil se cierra, aparecen marcadores en el mapa (source/layer `solaris-terraces` / `solaris-terraces-points`) y un toast breve explica los puntos amarillos; tocar un marcador abre un popup con nombre, «sol hasta las…» y enlace a Google Maps **por coordenadas exactas** (`query=lat%2Clng`, nunca búsqueda por nombre). Iconos SVG propios también aquí (sin emojis en toast/popup/lista).
- **Barra de hora finita a todo el ancho**: una sola fila baja sobre el mapa, hora pequeña, slider protagonista y botón de play diminuto a su derecha (objetivo táctil de 40 px aunque se vea fino), para tapar el mínimo mapa posible.
- **Datos y modelo restaurados**: `public/venues-sevilla.json` (2.541 locales OSM de Sevilla, catálogo local restaurado; la API consulta Overpass en vivo), `lib/terrace-search.ts` y su test, y la documentación en [docs/busqueda-terrazas-sol-sombra.md](docs/busqueda-terrazas-sol-sombra.md) y [docs/validation-geografica-2026-12-29.md](docs/validation-geografica-2026-12-29.md).
- **LiDAR NPC02 restaurado**: rutas `/api/lidar/analyse` y `/api/lidar/check-point`, `lib/lidar-cog.ts` (dependencia `geotiff` 3.0.5) y `lib/lidar-coverage.ts`, scripts en `scripts/lidar/` (procesador PNOA, plantilla y validador de observaciones) y `tests/lidar-coverage.test.ts`. Sin manifiesto COG configurado (`PNOA_LIDAR_MANIFEST_URL`, ver `.env.example`), terrazas y análisis usan el respaldo de edificios OpenStreetMap; el detalle de integración está en la sección «Integrar PNOA-LiDAR» de este README y en [docs/data-and-accuracy.md](docs/data-and-accuracy.md).
- **Mejoras de librería y buscador de lugares**: versiones de `a3c1b41` de `lib/area-analysis.ts`, `lib/building-heights.ts`, `lib/elevation.ts`, `lib/openfreemap-buildings.ts` y `lib/solar.ts` con sus tests, y geocodificador ampliado en `/api/geocode` (Photon + Overpass, categorías tipo «cafés en Triana», ordenación por cercanía). El buscador de lugares vuelve a estar conectado a **Google Places** como antes (clave pública en `NEXT_PUBLIC_GOOGLE_MAPS_DEMO_KEY` o `NEXT_PUBLIC_GOOGLE_MAPS_KEY`, ver `.env.example`) con **autocompletado predictivo mientras se escribe** (`AutocompleteSuggestion`, token de sesión, sesgo al centro del mapa, región `es`); al elegir una sugerencia se resuelven coordenadas con `fetchFields` y el mapa vuela ahí. Sin clave, o si Google falla, el autocompletado sigue con el respaldo gratuito Photon/Overpass/OSM. Para activarlo en producción: en Vercel → Settings → Environment Variables añade la clave (Demo Key personal sin facturación, 100 solicitudes/día por API, o clave de Google Cloud con Maps JavaScript API + Places API (New) y restricción por dominio) y redeploy.
- **Nombres de terrazas actualizados con Google**: los nombres OSM de algunos bares están desactualizados, así que con clave de Google los resultados de terrazas se enriquecen con el nombre actual de Google Places (`Place.searchNearby`, radio 60 m; solo se acepta si es hostelería o el nombre se parece, ver `lib/place-name-match.ts`) y se muestra en lista y popup, con nota «nombres actualizados con Google». Cuota cuidada: máximo 15 llamadas automáticas por búsqueda (30 si se despliega la lista completa) más el marcador tocado, concurrencia 3 y caché en memoria + `sessionStorage` por local (también los «sin coincidencia»), así repetir búsqueda no vuelve a gastar. Sin clave, sin coincidencia fiable o si Google falla, se conserva el nombre OSM. El enlace a Google Maps sigue siendo por coordenadas exactas.
- **PWA restaurada**: `public/manifest.webmanifest`, `public/icon.svg`, iconos generados (`app/icon.tsx`, `app/apple-icon.tsx`, rutas `icon-192`, `icon-192-v2`, `icon-512-v2`, `apple-touch-icon-v2` con `components/solaris-icon-art.tsx`) fusionados en `app/layout.tsx` manteniendo `viewport-fit=cover` y las fuentes actuales.
- **Calidad**: workflow `.github/workflows/quality.yml` (typecheck, tests, build y `py_compile` de los scripts LiDAR).
- Se mantiene todo lo de la Fase 0.4.2: pantalla completa, etiqueta de ubicación pequeña, capas solo Edificios 3D/Sombras, atribución mínima sin recuadro y sin secciones Posición solar/Analizar zona/Sol directo/Lectura.

**Fase 0.4.2 — Interfaz simplificada a petición de Javier (2027-01-02).**

- Botón pequeño de pantalla completa del mapa (Fullscreen API; en iPhone Safari, donde no se permite fullscreen de elementos, modo a pantalla completa propio con salida por el mismo botón).
- Etiqueta de ubicación mínima tipo pastilla, barra de hora inferior más compacta y atribución de datos diminuta sin recuadro en una esquina (sigue visible: es obligatoria por la licencia ODbL de OpenStreetMap).
- Capas reducidas a lo esencial: Edificios 3D y Sombras. Retiradas Columnas de sol (deck.gl), Hexágonos H3, Puntos (Supercluster), Relieve IGN y LiDAR, junto con sus librerías y el dibujo de zona (Terra Draw/Turf); las dependencias vuelven a ser solo MapLibre, Next, React y SunCalc.
- Panel inferior en orden: ubicación y fecha/hora primero y debajo «¿Da el sol aquí?» — tocar el mapa comprueba si ese punto recibe sol o está en sombra. Retiradas las secciones Posición solar, Analizar una zona, Sol directo estimado y Lectura del mapa.
- Iconos SVG propios de trazo fino en lugar de emoticonos/glifos.

**Fase 0.4.1 — Optimización móvil auditada en emulación táctil (iPhone, Android y landscape).**

- Al abrir, Solaris pide la ubicación del teléfono/navegador y centra el mapa ahí con marcador de posición, como hacía antes; botón «mi ubicación» (◎) para recentrar. Si se deniega el permiso o falla, el mapa se queda en Sevilla sin mensajes molestos (solo se avisa si se pulsa el botón). La posición solo se usa en el cliente y no se envía ni se guarda en ningún servidor. Fuera de España el sol y las sombras OSM funcionan con esas coordenadas; relieve y LiDAR del IGN solo cubren España.

- Mapa protagonista en móvil (intro compacta), panel de capas plegable tras el botón «Capas», objetivos táctiles de 44 px, inputs de 16 px sin zoom de iOS, `viewport-fit=cover` con safe-areas y landscape usable con panel lateral.
- El círculo de zona se dibuja con arrastre táctil propio (Terra Draw solo escucha ratón); al tocar un punto o terminar el círculo, la hoja inferior se abre mostrando el resultado y admite gesto de arrastre.
- Rendimiento: paleta día/noche solo al cambiar de banda de elevación, sombras recalculadas una vez por frame, rejilla de calor con debounce y sin depender de la hora exacta, deck.gl/H3/Supercluster en carga diferida, Turf modular y pixelRatio limitado en móvil.

**Fase 0.4 — Ciclo día/atardecer/noche estilo vídeo, capas de calor y dibujo con círculo.**

- Cielo y paleta del mapa según elevación solar: día claro, atardecer cálido, noche oscura con calles principales y puntos de luz cálidos.
- Línea temporal inferior de cristal con degradado amanecer→noche, hora grande, etiqueta (mañana/tarde/atardecer/noche) y cuenta atrás a la puesta de sol; panel de capas con interruptores.
- Columnas de calor deck.gl con horas de sol estimadas por rejilla, hexágonos H3 (h3-js) agregando esa rejilla y puntos agrupados con Supercluster, todos conmutables.
- Dibujo de zona con círculo mediante Terra Draw, además del polígono por puntos; superficie y centroide de la zona con Turf.

**Fase 0.3 — Visor solar interactivo con sombras auditadas y análisis de zona orientativo.**

- Interfaz web en español, adaptable a escritorio y móvil.
- Mapa 3D navegable con fecha y hora seleccionables.
- Posición solar calculada para fecha, hora y coordenadas locales de Europe/Madrid.
- Brújula celeste con azimut y elevación reales (norte arriba, este a la derecha y el cenit en el centro).
- Selector horario completo (00:00–23:55) con precisión de 5 minutos, accesos directos a salida del sol, mediodía solar y puesta de sol, y recorrido animado en pasos de 15 minutos.
- Interfaz móvil con mapa protagonista y panel de controles desplegable inferior, controles táctiles y acceso directo a capas de relieve/LiDAR.
- Dibujo de áreas (terrazas, patios y plazas) y estimación de puntos con sol en el instante seleccionado, horas medias de sol al día y fracción de muestras con cuatro horas o más.
- Consulta de MDT/MDS públicos de IGN/CNIG a 5 m para el análisis de áreas, con alternativa basada en edificios OSM si el servicio falla.
- Luminosidad ambiental del mapa adaptada a la elevación solar; el indicador representa intensidad geométrica teórica, no superficie iluminada.
- Base cartográfica Positron de OpenFreeMap y edificios 3D desde el mismo origen vectorial OpenMapTiles, sin mezclar huellas de proveedores distintos ni esperar a Overpass.
- Consulta en segundo plano de huellas OSM mediante Overpass para las sombras y la comprobación puntual; los dos servidores se consultan en paralelo y las respuestas se cachean durante 30 minutos.
- Búsqueda de direcciones mediante Nominatim.
- Extrusión 3D de edificios, diferenciando alturas OSM explícitas, estimaciones por plantas, datos vectoriales y alturas genéricas.
- Capa de sombra georreferenciada que barre cada huella de edificio según el vector solar, conservando mejor entrantes y patios que una envolvente convexa.
- Consulta ampliada de edificios hacia el lado desde el que llega la luz para captar sombras que entran desde fuera de la vista.
- Selección de cualquier punto del mapa: comprobación del rayo solar contra huellas de edificios y su altura estimada; distingue también cuando se pulsa sobre un edificio.
- Indicador visible de procedencia de altura de cada edificio: etiqueta OSM, número de plantas o altura genérica estimada.

## Sistema visual e interacción

La interfaz prioriza el mapa 3D y utiliza una única fuente de luz: la posición solar calculada para el instante seleccionado. La línea temporal es la interacción principal; permite ajustar la hora en pasos de 5 minutos o saltar a salida, mediodía solar y puesta de sol. El indicador circular resume la intensidad solar directa teórica y las métricas se organizan en una cuadrícula compacta tipo bento.

Las decisiones de diseño se contrastaron con estas referencias:
- [60fps.design](https://60fps.design): transiciones breves, estados claros y feedback progresivo. Su MCP de pago se centra en animaciones iOS, por lo que no se incorpora al frontend web.
- [Component Gallery](https://component.gallery): controles con estados identificables, accesibles y consistentes.
- [Realtime Colors](https://www.realtimecolors.com): colores semánticos y revisión del contraste de texto.
- [Bento Grids](https://bentogrids.com): agrupación compacta de métricas sin competir con el mapa.
- [ShaderGradient](https://shadergradient.co): se descarta un segundo canvas 3D animado para no competir por la GPU con MapLibre; el tratamiento ambiental se realiza con CSS ligero.
- [Footer.design](https://footer.design): se mantiene un pie de página compacto, propio de una herramienta de trabajo y no de una landing comercial.

No se han añadido dependencias de interfaz ni servicios de pago para aplicar estos patrones. Las animaciones respetan la preferencia del usuario por movimiento reducido.
## Precisión y limitaciones

Las sombras actuales son **orientativas**, no una simulación física de precisión. La capa del mapa barre la huella de cada edificio según el vector solar y conserva mejor sus entrantes y patios. Las alturas OSM se convierten desde unidades métricas o imperiales, y las estructuras elevadas conservan su cota de arranque. El comprobador de un punto lanza un rayo hacia el Sol e intersecta las huellas OSM, comparando la altura del rayo con el intervalo vertical del edificio. El modelo geométrico del mapa supone edificios verticales sobre terreno localmente plano, utiliza alturas OSM validadas hasta 300 m y limita la longitud horizontal de cada sombra a 1,8 km. El análisis de áreas incorpora la primera cobertura de terreno/superficie LiDAR a 5 m cuando está disponible, pero sigue dependiendo de la precisión de las huellas y no es una simulación física de fachadas, copas permeables o toldos.

Todavía no se incorporan:
- Una simulación completa de oclusión de toldos, pérgolas, árboles pequeños y mobiliario urbano. El MDS nacional de primera cobertura sí aporta obstáculos y vegetación a 5 m para el análisis de áreas, pero su antigüedad y resolución no permiten resolverlos todos.
- Integración directa de los modelos PNOA de 0,5 m de la tercera cobertura. El análisis actual usa los modelos numéricos de 5 m de la primera cobertura cuando el servicio oficial responde.
- Alturas de edificios contrastadas de forma sistemática con Catastro o con la nube LiDAR de tercera cobertura.
- Ray casting continuo contra un modelo de terreno y superficies LiDAR de alta resolución de 0,5 m, árboles, toldos, pérgolas y fachadas no verticales en toda la capa del mapa.
- Porcentajes de superficie o mesas con sol.

El análisis de zonas usa una malla de 5 m de la primera cobertura LiDAR y hasta 450 puntos de muestreo; los porcentajes representan muestras, no superficie certificada. Por tanto, el prototipo no debe utilizarse como garantía de insolación de una terraza concreta. La siguiente gran fase es integrar geometría y alturas de alta resolución y validar el resultado frente a ubicaciones reales.

## Desarrollo local

Requiere Node.js **20.9 o superior**.

```bash
npm install
npm run dev
```

Abre http://localhost:3000.

Comprobaciones:

```bash
npm run typecheck
npm test
npm run build
```

## Tecnologías

- Next.js 16 + React + TypeScript.
- MapLibre GL JS para el visor cartográfico 3D.
- SunCalc para la posición solar.
- OpenStreetMap / Overpass para huellas, atributos de edificios y terrazas con mesas exteriores.
- Photon (OpenStreetMap) + Overpass para búsqueda de lugares y categorías en `/api/geocode`, sin claves.
- GeoTIFF (`geotiff`) para leer ventanas de COG PNOA-LiDAR NPC02 en el servidor.
- PWA: manifest e iconos propios generados con `next/og`.
- CSS propio para el sistema visual.
- Retiradas en la Fase 0.4.2 a petición de Javier: Terra Draw, Turf, deck.gl, h3-js y Supercluster (capas de calor/hexágonos/puntos y dibujo de zona fuera de la interfaz).
- No incorporados: react-map-gl (ya se usa MapLibre directo) y ngraph.path (Solaris no calcula rutas). PMTiles y Overture Maps quedan para la fase LiDAR: PMTiles servirá las teselas propias de sombras/terreno sin servidor cuando se procese el PNOA, y Overture puede mejorar alturas donde OSM no tiene etiqueta, revisando antes la licencia y atribución de cada conjunto de datos.

Las consultas a Overpass y Photon se realizan a través de rutas del servidor Next.js en `/api/buildings`, `/api/geocode` y `/api/terraces`; el análisis LiDAR de alta resolución se sirve desde `/api/lidar/analyse` y la comprobación de campo desde `/api/lidar/check-point` (ambas requieren `PNOA_LIDAR_MANIFEST_URL`; sin él, respaldo OSM). Las consultas de edificios validan el tamaño del área y utilizan caché.

## Próximas fases

La tercera cobertura PNOA-LiDAR (2022–2025) ya publica Andalucía con clasificación NPC02. Su ficha describe ficheros LAZ de 1 × 1 km y densidad nominal de 5 puntos/m². El diseño de integración y sus límites están documentados en [docs/data-and-accuracy.md](docs/data-and-accuracy.md).

1. Validar orientación solar y sombras en ubicaciones de Sevilla.
2. Incorporar geometría de edificios y alturas verificadas.
3. Procesar PNOA LiDAR y terreno para sombras mediante oclusión geométrica.
4. ~~Añadir catálogo de terrazas~~ Hecho en la Fase 0.4.3 (buscador de terrazas al sol restaurado); queda refinar la estimación de superficie/mesas con sol y validar «sol hasta» en campo.
5. Escalar cobertura y optimizar rendimiento.

## Integrar PNOA-LiDAR tercera cobertura NPC02 (50 cm)

El código no descarga LAZ automáticamente ni incluye datos PNOA. Primero hay que descargar del [catálogo oficial CNIG — LiDAR 3.ª cobertura](https://centrodedescargas.cnig.es/CentroDescargas/catalogo.do?Serie=LIDA3) los bloques de Andalucía cuya ficha indique NPC02. No mezcles LAZ NPC01 con NPC02: el manifiesto los rechaza si se etiquetan incorrectamente, pero la selección del fichero y su clasificación debe comprobarse en el catálogo.

El procesador requiere PDAL con `readers.las`, `filters.range`, `writers.gdal`, y GDAL con el driver COG. Para cada LAZ NPC02:

```bash
python3 scripts/lidar/process-pnoa-lidar.py /ruta/al/bloque-NPC02.laz \
  --classification NPC02 \
  --output-dir ./lidar-sevilla \
  --public-base-url https://TU-CDN/solaris/lidar/sevilla \
  --tile-id SEVILLA-0001
```

El comando genera cuatro COG alineados a 0,5 m: `dtm` (clase suelo), `buildings` (edificios y estructuras), `vegetation` (clases de vegetación) y `coverage` (máscara de retornos válidos). También guarda el SHA-256 del LAZ fuente y actualiza `manifest.json`. Repite el proceso con cada bloque NPC02 que quieras publicar; conserva todos los COG y el manifiesto en el mismo bucket/CDN HTTPS. No subas el LAZ original a la web pública.

En el servidor (`.env.local` o variables de Vercel) configura:

- `PNOA_LIDAR_MANIFEST_URL`: URL HTTPS pública de `manifest.json`.
- `PNOA_LIDAR_ALLOWED_HOSTS` (opcional): lista separada por comas de los hosts HTTPS donde estén alojados el manifiesto y los COG. Si se omite, sólo se aceptan COG en el mismo host del manifiesto.

El servidor selecciona los tiles que intersectan el área y lee por rangos únicamente las ventanas solicitadas. Sin manifiesto, sin tile para el área o con cobertura parcial, mantiene el respaldo OpenStreetMap (y el LiDAR de 5 m donde aplique) y no muestra el dato NPC02 como disponible. Las observaciones de campo se validan con `scripts/lidar/validate-observations.py` y la plantilla `scripts/lidar/observations-template.csv`; ver [docs/validation-geografica-2026-12-29.md](docs/validation-geografica-2026-12-29.md).

## Datos y atribución

Los datos de OpenStreetMap están sujetos a la licencia ODbL y requieren atribución. Los conjuntos oficiales del IGN/CNIG y Catastro deberán integrarse respetando sus condiciones específicas de uso y atribución.

# SOLARIS — El mapa del sol

SOLARIS es un visor geoespacial para explorar cómo incide el sol y cómo se proyectan las sombras en espacios urbanos. La primera zona de trabajo es Sevilla; la arquitectura se prepara para ampliar la cobertura al resto de España.

## Estado actual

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
- OpenStreetMap / Overpass para huellas y atributos de edificios.
- Nominatim para geocodificación.
- CSS propio para el sistema visual.
- Terra Draw (+ adaptador MapLibre) para dibujar la zona con círculo; Turf para geometría (área, centroide, distancias).
- deck.gl (@deck.gl/maplibre + layers) para columnas de calor de horas de sol; h3-js para hexágonos; Supercluster para agrupar puntos.
- No incorporados: react-map-gl (ya se usa MapLibre directo) y ngraph.path (Solaris no calcula rutas). PMTiles y Overture Maps quedan para la fase LiDAR: PMTiles servirá las teselas propias de sombras/terreno sin servidor cuando se procese el PNOA, y Overture puede mejorar alturas donde OSM no tiene etiqueta, revisando antes la licencia y atribución de cada conjunto de datos.

Las consultas a Overpass y Nominatim se realizan a través de rutas del servidor Next.js en `/api/buildings` y `/api/geocode`. Las consultas de edificios validan el tamaño del área y utilizan caché.

## Próximas fases

La tercera cobertura PNOA-LiDAR (2022–2025) ya publica Andalucía con clasificación NPC02. Su ficha describe ficheros LAZ de 1 × 1 km y densidad nominal de 5 puntos/m². El diseño de integración y sus límites están documentados en [docs/data-and-accuracy.md](docs/data-and-accuracy.md).

1. Validar orientación solar y sombras en ubicaciones de Sevilla.
2. Incorporar geometría de edificios y alturas verificadas.
3. Procesar PNOA LiDAR y terreno para sombras mediante oclusión geométrica.
4. Añadir catálogo de terrazas y estimación de superficie/mesas con sol.
5. Escalar cobertura y optimizar rendimiento.

## Datos y atribución

Los datos de OpenStreetMap están sujetos a la licencia ODbL y requieren atribución. Los conjuntos oficiales del IGN/CNIG y Catastro deberán integrarse respetando sus condiciones específicas de uso y atribución.

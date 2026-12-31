# SOLARIS — El mapa del sol

SOLARIS es un visor geoespacial para explorar cómo incide el sol y cómo se proyectan las sombras en espacios urbanos. La primera zona de trabajo es Sevilla; la arquitectura se prepara para ampliar la cobertura al resto de España.

## Estado actual

**Fase 0.3 — Visor solar interactivo con sombras auditadas y análisis de zona orientativo.**

- Interfaz web en español, adaptable a escritorio y móvil.
- Mapa 3D navegable con fecha y hora seleccionables.
- Posición solar calculada para fecha, hora y coordenadas locales de Europe/Madrid.
- Brújula celeste con azimut y elevación reales (norte arriba, este a la derecha y el cenit en el centro).
- Selector horario completo (00:00–23:55) con precisión de 5 minutos, accesos directos a salida del sol, mediodía solar y puesta de sol, y recorrido animado en pasos de 15 minutos.
- Interfaz móvil con mapa protagonista y panel de controles desplegable inferior, controles táctiles y acceso directo a capas de relieve/LiDAR.
- Dibujo de áreas (terrazas, patios y plazas) y estimación de puntos con sol en el instante seleccionado, horas medias de sol al día y fracción de muestras con cuatro horas o más.
- Consulta de MDT/MDS públicos de IGN/CNIG a 5 m como respaldo para el análisis de áreas.
- Integración preparada para PNOA-LiDAR de tercera cobertura NPC02 a resolución nativa de 0,5 m mediante COG alojados en almacenamiento HTTPS; el servidor lee sólo las ventanas necesarias y comprueba EPSG:25830, alineación y cobertura.
- Capas NPC02 separadas para terreno, edificios/estructuras y vegetación; el dosel vegetal se informa como oclusión potencial y no como pared opaca.
- Captura local de observaciones reales de sol/sombra en puntos del mapa, exportación CSV y cálculo de métricas de validación contra predicciones LiDAR.
- Luminosidad ambiental del mapa adaptada a la elevación solar; el indicador representa intensidad geométrica teórica, no superficie iluminada.
- Base cartográfica Positron de OpenFreeMap y edificios 3D desde el mismo origen vectorial OpenMapTiles, sin mezclar huellas de proveedores distintos ni esperar a Overpass.
- Consulta en segundo plano de huellas OSM mediante Overpass para las sombras y la comprobación puntual; los dos servidores se consultan en paralelo y las respuestas se cachean durante 30 minutos.
- Buscador de establecimientos con sugerencias (hasta cinco), selección directa y centrado del mapa; búsqueda de nombres comerciales mediante Photon y Overpass, con direcciones verificadas para los distintos negocios Jaramillo de Tomares.
- Buscador gratuito sin claves ni facturación: autocompletado de Photon (OpenStreetMap), tolerancia a errores tipográficos y búsqueda complementaria de nombres comerciales con Overpass. Los resultados se ordenan dando prioridad a establecimientos cercanos y se muestran con atribución a OpenStreetMap.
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

Las sombras actuales son **orientativas**, no una simulación física de precisión. La capa del mapa barre la huella de cada edificio según el vector solar y conserva mejor sus entrantes y patios. Las alturas OSM se convierten desde unidades métricas o imperiales, y las estructuras elevadas conservan su cota de arranque. El comprobador de un punto lanza un rayo hacia el Sol e intersecta las huellas OSM, comparando la altura del rayo con el intervalo vertical del edificio. El modelo geométrico del mapa supone edificios verticales sobre terreno localmente plano, utiliza alturas OSM validadas hasta 300 m y limita la longitud horizontal de cada sombra a 1,8 km. El análisis de áreas incorpora la primera cobertura de terreno/superficie LiDAR a 5 m cuando está disponible. El informe distingue entre celdas LiDAR disponibles en los puntos de muestreo y rayos solares con cobertura completa hasta 400 m; si faltan celdas a lo largo de un rayo, se recurre a la estimación OSM para esa comprobación. Sigue dependiendo de la precisión de las huellas y no es una simulación física de fachadas, copas permeables o toldos.

Todavía no se incorporan:
- Una simulación completa de oclusión de toldos, pérgolas, árboles pequeños y mobiliario urbano. El MDS nacional de primera cobertura sí aporta obstáculos y vegetación a 5 m para el análisis de áreas, pero su antigüedad y resolución no permiten resolverlos todos.
- Alturas exactas para edificios sin etiquetas fiables: los valores por tipología y las alturas inferidas por plantas siguen siendo estimaciones.
- Despliegue de los COG NPC02: la ruta y el procesador están implementados, pero cada tile LAZ debe descargarse del catálogo oficial, procesarse y publicarse en almacenamiento HTTPS antes de poder usar la cobertura 50 cm.
- Descarga/procesamiento automático de bloques PNOA y generación de un catálogo nacional completo: el flujo actual procesa tiles suministrados por el operador.
- Contraste sistemático de todas las huellas con Catastro y observaciones de campo suficientes.
- Ray casting continuo en toda la capa general del mapa; el LiDAR de tercera cobertura se utiliza inicialmente en el análisis de áreas y la comprobación puntual de campo.
- Modelo físico de transmisión de luz a través de copas, toldos, pérgolas y fachadas no verticales.
- Porcentajes certificados de superficie o mesas con sol.

El análisis de zonas prefiere superficies NPC02 de 0,5 m cuando existe un manifiesto de COG para el área; si no está instalado o no hay cobertura, utiliza la primera cobertura de 5 m. El muestreo de alta resolución aumenta hasta 1.000 puntos y separa edificios de vegetación. Los porcentajes representan puntos muestreados, no superficie certificada. El modelo no representa nubes, toldos ni transmisión óptica de las copas. La aplicación permite guardar observaciones de sol/sombra en el navegador y exportarlas; hasta que se recoja una muestra real suficiente, no debe afirmarse que el modelo está validado.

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

Las consultas a Overpass y Nominatim se realizan a través de rutas del servidor Next.js en `/api/buildings` y `/api/geocode`. Las consultas de edificios validan el tamaño del área y utilizan caché. El análisis de alta resolución se sirve desde `/api/lidar/analyse` y la comprobación de campo desde `/api/lidar/check-point`; ambas rutas requieren `PNOA_LIDAR_MANIFEST_URL`.

## Próximas fases

La tercera cobertura PNOA-LiDAR (2022–2025) ya publica Andalucía con clasificación NPC02. Su ficha describe ficheros LAZ de 1 × 1 km y densidad nominal de 5 puntos/m². El diseño de integración y sus límites están documentados en [docs/data-and-accuracy.md](docs/data-and-accuracy.md).

1. Validar orientación solar y sombras en ubicaciones de Sevilla.
2. Incorporar geometría de edificios y alturas verificadas.
3. Procesar PNOA LiDAR y terreno para sombras mediante oclusión geométrica.
4. Añadir catálogo de terrazas y estimación de superficie/mesas con sol.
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

En Vercel configura:

- `PNOA_LIDAR_MANIFEST_URL`: URL HTTPS pública de `manifest.json`.
- `PNOA_LIDAR_ALLOWED_HOSTS` (opcional): lista separada por comas de los hosts HTTPS donde estén alojados el manifiesto y los COG. Si se omite, sólo se aceptan COG en el mismo host del manifiesto.

Después de configurar estas variables, redepliega el proyecto. El servidor selecciona los tiles que intersectan el área y lee por rangos únicamente las ventanas solicitadas. Sin manifiesto, sin tile para el área o con cobertura parcial, mantiene el servicio LiDAR de 5 m como respaldo y no muestra el dato NPC02 como disponible.

### Validación con observaciones reales

En el mapa, selecciona un punto de suelo y pulsa **Veo sol** o **Veo sombra** según lo que observes en ese instante. SOLARIS consulta su predicción NPC02 para la misma hora, guarda el par observado/predicho en el almacenamiento local de ese navegador y permite exportar `solaris-observaciones-campo.csv`. No se envían observaciones a un servidor ni se comparten entre usuarios.

Para obtener métricas reproducibles:

```bash
python3 scripts/lidar/validate-observations.py \
  --input solaris-observaciones-campo.csv \
  --output informe-validacion.json
```

El informe incluye matriz de confusión, precisión, recall, especificidad, balanced accuracy y tasas de falso sol/falsa sombra, además de resultados por fuente y resolución. El script marca como insuficiente una muestra inferior a 30 observaciones; ese umbral sólo permite una revisión inicial, no una validación estadística definitiva. Registra las observaciones en cielo despejado y sobre suelo libre. Los toldos, nubes, árboles, mobiliario y cambios desde la fecha del vuelo pueden explicar discrepancias que el modelo geométrico no representa.

## Datos y atribución

Los datos de OpenStreetMap están sujetos a la licencia ODbL y requieren atribución. Los conjuntos oficiales del IGN/CNIG y Catastro deberán integrarse respetando sus condiciones específicas de uso y atribución.

## Búsqueda opcional con Google Maps

SOLARIS conserva la búsqueda gratuita de OpenStreetMap/Nominatim como alternativa.
Para probar los resultados oficiales de Google Places, genera una **Maps Demo Key**
con una cuenta personal de Google y añádela a `.env.local` como
`NEXT_PUBLIC_GOOGLE_MAPS_DEMO_KEY`. En Vercel, configura esa misma variable en
las variables de entorno de producción y vuelve a desplegar.

La clave de demostración no requiere tarjeta ni cuenta de facturación y permite
hasta 100 solicitudes diarias por cada API compatible. Al llegar al límite,
las solicitudes se pausan hasta el día siguiente y no generan cargos. Es una
opción para pruebas y prototipos, no para producción; tampoco incluye fotos ni
reseñas aportadas por usuarios. SOLARIS utiliza el Places UI Kit para mostrar
los resultados de Google junto al visor cartográfico propio y mantiene
OpenStreetMap como alternativa gratuita.

Guía oficial: https://developers.google.com/maps/documentation/javascript/demo-key

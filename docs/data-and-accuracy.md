# Datos geográficos y estrategia de precisión

Última revisión: 28 de diciembre de 2026.

Este documento define cómo evolucionar desde las sombras aproximadas del prototipo hasta un modelo espacial verificable. No implica que los datos LiDAR ya estén descargados o procesados en producción.

## Fuentes oficiales y abiertas

### PNOA LiDAR — fuente de alturas y obstáculos

Producto oficial: [LiDAR 3.ª cobertura (2022–2025), Centro de Descargas CNIG](https://centrodedescargas.cnig.es/CentroDescargas/catalogo.do?Serie=LIDA3).

La ficha del producto describe nubes de puntos en formato LAZ, bloques de 1 × 1 km, densidad de 5 puntos/m² o superior y bandas RGBI. La clasificación incluye NPC01 (automática inicial), NPC02 (edición básica) y NPC03 (clasificación avanzada, donde esté publicada).

**Situación en Andalucía:** el CNIG anunció el 1 de septiembre de 2026 la publicación de la clasificación NPC02 para Andalucía. La edición básica mejora la revisión de clases minoritarias y añade clases avanzadas respecto a NPC01. Antes de procesar un bloque hay que comprobar en el catálogo el nivel de clasificación y la fecha exacta de ese fichero: no todos los bloques tienen por qué haber recibido la misma actualización.

Referencia de cobertura y productos: [Portal PNOA LiDAR](https://pnoa.ign.es/web/portal/pnoa-lidar/productos-a-descarga) · [Novedades CNIG](https://centrodedescargas.cnig.es/CentroDescargas/novedades?codSerie=LIDA3).

### MDS50 cm / MDT50 cm — superficies raster para primera integración

El CNIG publicó el 15 de diciembre de 2026 el **MDS50cm_V1 de la tercera cobertura para Andalucía**, generado a partir de la clasificación inicial NPC01. El catálogo lo distribuye en formato COG, con píxel de 0,50 m, cortes de hoja 1:5.000 y alturas ortométricas. El MDT50cm de la tercera cobertura para Andalucía ya había recibido una publicación V1 en mayo de 2026.

Estos modelos permiten una primera prueba de oclusión de superficie sin procesar todavía la nube LAZ completa:
- MDS para representar la parte superior de edificios, árboles y otros objetos.
- MDT para obtener la cota del terreno y calcular alturas relativas.
- Diferencia MDS–MDT como aproximación de altura de obstáculos.

**Limitación:** MDS50cm_V1 es provisional y procede de NPC01; no distingue por sí solo si un obstáculo es edificio, árbol, toldo o ruido. Debe usarse como primera capa de superficie y contrastarse/actualizarse con la nube NPC02. El mosaico no sustituye una geometría 3D separada cuando haya que identificar el tipo de objeto o calcular mesas y toldos.

Referencias: [Novedades CNIG — publicación MDS50cm Andalucía, 15-12-2026](https://centrodedescargas.cnig.es/CentroDescargas/novedades?codSerie=MDS50) · [Novedades CNIG — MDT50cm](https://centrodedescargas.cnig.es/CentroDescargas/novedades?codSerie=MDT01).

### Catastro — geometría y contraste de edificios

La Dirección General del Catastro ofrece cartografía catastral mediante WMS de forma libre y gratuita. El propio servicio advierte que no debe utilizarse para descargar masivamente porciones mediante peticiones sucesivas.

Uso previsto:
- Contrastar huellas, alineaciones y divisiones de edificios.
- Consulta visual puntual en la aplicación o herramientas de control.
- No usar el WMS como mecanismo de scraping ni como sustituto de una descarga de datos con condiciones apropiadas.

Referencia: [Servicios WMS del Catastro](https://www.catastro.hacienda.gob.es/es-ES/wms.html).

### OpenStreetMap — calles, POIs y contexto urbano

OSM aporta calles, nombres, usos, POIs, huellas y atributos auxiliares como `height` o `building:levels`. Los datos se mantienen sujetos a ODbL y requieren atribución.

SOLARIS usa dos rutas complementarias:
- **OpenFreeMap Positron / OpenMapTiles:** el mapa base y la extrusión 3D comparten el mismo origen vectorial `openmaptiles`, evitando desajustes entre huellas de proveedores diferentes. La capa 3D solo utiliza `render_height` y `render_min_height` válidos, excluye `hide_3d` y anima la extrusión entre los niveles de zoom 15 y 16. No inventa alturas cuando faltan atributos.
- **Overpass:** descarga en segundo plano de huellas detalladas para generar sombras y consultar puntos. Las dos instancias públicas se prueban en paralelo y las respuestas se cachean 30 minutos.

OSM es útil como capa viva de contexto, pero las alturas inferidas a partir del número de plantas deben identificarse como estimaciones y nunca confundirse con observación LiDAR. OpenMapTiles puede derivar `render_height` a partir de las plantas con una regla distinta a la estimación detallada de SOLARIS; por eso la aplicación mantiene la procedencia `vector` separada de `levels`. Las teselas vectoriales agilizan la visualización inicial; no sustituyen a los datos geométricos detallados que necesita el modelo de sombras.

## Flujo de procesamiento LiDAR propuesto

### 1. Inventario y validación de cada bloque

Antes de aceptar un fichero LAZ, registrar:
- Nombre, identificador del producto, fecha de vuelo y nivel NPC.
- Límites del bloque y sistema de referencia horizontal.
- Sistema vertical (el producto indica alturas ortométricas).
- Densidad real, clases disponibles, cantidad de puntos y tamaño.
- Hash del fichero original y versión de las herramientas de procesamiento.

Para Sevilla se espera trabajar en ETRS89 / UTM zona 30N, pero el CRS debe confirmarse leyendo los metadatos de cada fichero, no sólo por el nombre del bloque.

### 2. Superficies derivadas

**Vía rápida para Sevilla:** localizar los cortes MDS50 cm y MDT50 cm que intersectan el área, descargar sus COG, validar CRS/fecha/NoData y generar una primera capa de oclusión de prueba. Registrar expresamente que la superficie procede de NPC01 provisional.

**Vía completa:** con PDAL/GDAL y una resolución de partida de 0,5–1,0 m, generar por bloque:
- **DTM:** modelo del terreno a partir de puntos clasificados como suelo.
- **DSM:** superficie superior a partir de edificios, vegetación y demás retornos válidos.
- **nDSM:** DSM menos DTM, para expresar la altura de objetos sobre el terreno local.
- **Máscara de edificios:** puntos de edificios y/o polígonos catastrales/OSM contrastados.
- **Máscara de vegetación:** retornos de vegetación, conservando clases y altura de copa.

El tamaño de píxel se validará contra la densidad real y los huecos de captura. No se debe asumir que una densidad nominal de 5 puntos/m² garantiza una celda completa de 0,5 m en todas las partes del bloque.

### 3. Enriquecimiento de edificios

Cruzar la nube/superficie LiDAR con huellas de edificio. Calcular métricas robustas de altura por huella (por ejemplo, percentiles de altura sobre terreno), descartar puntos anómalos y marcar:
- altura medida o derivada de LiDAR;
- altura estimada por OSM;
- discrepancias Catastro/OSM/LiDAR;
- fecha de captura y cobertura del dato.

La interfaz debe conservar la procedencia y calidad de cada valor.

### 4. Cálculo de insolación en un punto

**Lo que hace el prototipo actual:** convierte la hora local a UTC, calcula el vector solar y, para un punto seleccionado, lanza un rayo en dirección al Sol contra huellas OSM extruidas como prismas verticales. La capa de sombra del mapa barre la huella de cada edificio según el vector de sombra y conserva mejor patios y entrantes. Ambos cálculos suponen terreno plano y paredes verticales, y las alturas pueden ser estimadas.

**Lo que falta para una terraza real:**
1. Incluir terreno, edificios, vegetación, pérgolas y toldos en la misma estructura de oclusión.
2. Modelar alturas de mesa, bancos, toldos y superficies transitables.
3. Muestrear múltiples puntos del área útil (no sólo el centro).
4. Agregar fracción de puntos iluminados y duración de sol durante la franja seleccionada.

La etapa completa de ray casting debe ejecutarse sobre una estructura espacial optimizada (malla, BVH o representación raster/voxel apropiada). El comprobador actual es sólo una primera prueba de visibilidad frente a edificios OSM; no sirve para publicar porcentajes de mesas con sol.

### 5. Publicación y servicio

No consultar ni procesar LAZ en cada petición de usuario. Preprocesar y versionar bloques, almacenar productos derivados y publicarlos mediante endpoints o tiles cacheables. Las consultas de la aplicación deben recuperar productos ya calculados y combinar sólo el instante solar y el área solicitada.

## Calidad, vigencia y límites

- LiDAR describe el territorio en la fecha del vuelo, no necesariamente el estado actual.
- Obras recientes, demoliciones, árboles podados, toldos, pérgolas y mobiliario pueden no aparecer o haber cambiado.
- Una clasificación NPC02 mejora la identificación de objetos, pero no garantiza una clasificación perfecta en cada punto.
- Los edificios y árboles no deben tratarse como objetos equivalentes: la vegetación es permeable, variable y dependiente de la estación.
- La altura de una terraza, mesa o toldo debe representarse como una hipótesis explícita si no existe una fuente observada.
- La incertidumbre final debe contemplar resolución del dato, antigüedad, oclusiones omitidas y calidad de las alturas.

Hasta disponer de bloques procesados y una batería de validación local, SOLARIS muestra el resultado actual como **sombra orientativa**, no como una medición precisa ni garantía de insolación.

## Validación en Sevilla

Seleccionar parcelas de prueba que incluyan:
- Calles estrechas con edificios altos.
- Plazas abiertas.
- Patios y manzanas con geometrías interiores.
- Espacios con arbolado.
- Terrazas con toldos o pérgolas, que deben marcarse como no observables si no hay geometría.

Comparar escenas y sombras con fotografías/observaciones registradas en fecha y hora conocidas. Reportar errores por tipo de espacio, hora y estación; no publicar un único porcentaje global que esconda los casos difíciles.

## Licencias y reconocimiento

- PNOA/CNIG: el producto de descarga muestra condiciones de uso compatibles con CC-BY 4.0 y obligación de reconocer y mencionar el origen y la propiedad; comprobar las condiciones aplicables al fichero concreto y sus derivados.
- Catastro WMS: respetar las condiciones del servicio y su límite frente a descargas masivas.
- OpenStreetMap: atribución visible y cumplimiento de ODbL.

La pantalla de créditos de SOLARIS debe identificar la fuente, fecha/versión y tipo de dato utilizado por cada capa.


## Integración disponible en SOLARIS

SOLARIS diferencia dos productos que no deben confundirse:

1. **Sombras del mapa general:** geometría OSM con alturas explícitas, alturas inferidas por plantas o una altura genérica de 5 m. Los pies y pulgadas se convierten a metros; las alturas compuestas/implausibles se rechazan. Se reconocen `min_height` y `building:min_level`. El mapa admite alturas de edificios validadas hasta 300 m y limita las sombras a 1.800 m. Las piezas solapadas se componen una sola vez por capa para que la opacidad no se acumule.
2. **Análisis de una zona dibujada:** consulta el MDT y el MDS numéricos de la primera cobertura PNOA-LiDAR a 5 m cuando el WCS está disponible. Descarga además edificios OSM de un entorno de 450 m alrededor del perímetro y los procesa en un índice métrico reutilizable. El ray casting de edificios se limita a 400 m. Si falla el WCS, se utiliza el análisis OSM sin terreno; si falla la descarga de edificios locales, el cálculo se detiene en vez de mezclar edificios antiguos de otra ubicación.

Las capas visuales MDT y LiDAR se sirven mediante WMTS del IGN/CNIG. No se utilizan como alturas numéricas del modelo de edificios.

La tercera cobertura del PNOA (2022–2025) tiene datos NPC02 publicados para Andalucía y un MDS50 cm V1 provisional basado en NPC01. Los COG de 0,5 m no se descargan ni procesan aún en SOLARIS. Para incorporarlos habrá que descargarlos por hojas, registrar CRS/fecha/clasificación, generar superficies derivadas y validar las sombras frente a escenas reales.

El análisis de zonas toma hasta 450 muestras, excluye puntos dentro de huellas OSM conocidas, calcula la visibilidad en el instante seleccionado y recorre el intervalo salida–puesta en pasos de 30 minutos. Informa del porcentaje de puntos con sol ahora, horas medias por punto y fracción de muestras que alcanzan al menos cuatro horas de sol. También separa la cobertura de celdas LiDAR presentes bajo los puntos y la cobertura completa de los rayos solares hasta 400 m; cuando el rayo sale del raster o encuentra NoData, se usa el modelo OSM para esa comprobación y no se contabiliza como rayo LiDAR completo. Rechaza perímetros que se cruzan entre sí, demasiado pequeños, grandes o alargados.

Las mallas de 5 m contienen terreno y objetos elevados, pero no distinguen cada objeto ni su permeabilidad. Los valores publicados son proporciones de puntos muestreados, no superficie certificada. Los resultados siguen siendo **estimaciones orientativas**.

**Limitaciones de cobertura:** las consultas de edificios consumen vías OSM `way` etiquetadas como edificio; no se reconstruyen todavía todas las relaciones multipolígono, huecos, partes de edificio ni fachadas. El mapa general supone paredes verticales sobre terreno localmente plano; el terreno LiDAR sólo entra en el análisis de áreas. Los árboles, toldos, pérgolas y mobiliario no tienen todavía un modelo separado y fiable.

Fuentes de los servicios: [MDT 5 m del IGN](https://api-coverages.idee.es/collections/EL.ElevationGridCoverage_25830_5_PB) · [Visualizadores PNOA-LiDAR](https://pnoa.ign.es/pnoa-lidar/visualizadores-y-servicios-web) · [especificaciones por cobertura](https://pnoa.ign.es/web/portal/pnoa-lidar/especificaciones-tecnicas) · [MDS 50 cm, tercera cobertura](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-superficies-mds50cm-tercera-cobertura).

## Integración de la tercera cobertura NPC02 a 50 cm

### Estado de los productos oficiales

- La tercera cobertura PNOA-LiDAR (2022–2025) distribuye nube de puntos LAZ por bloques de 1 × 1 km, con densidad nominal de 5 puntos/m² o superior.
- Andalucía dispone de clasificación NPC02 publicada. El nivel NPC02 incorpora edición básica de clases, pero no equivale a una clasificación perfecta ni a una observación sin incertidumbre.
- Los MDT/MDS de 50 cm V1 publicados para Andalucía se generaron a partir de NPC01. No deben presentarse como un MDS derivado de NPC02.
- Por este motivo, SOLARIS utiliza la nube LAZ NPC02 como fuente de verdad para construir las capas clasificadas. Los productos MDS50cm V1 pueden servir para inspección/contraste, no para fingir clasificación NPC02.

Fuentes de producto: [catálogo CNIG — LiDAR 3.ª cobertura](https://centrodedescargas.cnig.es/CentroDescargas/catalogo.do?Serie=LIDA3) · [especificaciones técnicas PNOA-LiDAR](https://pnoa.ign.es/web/portal/pnoa-lidar/especificaciones-tecnicas) · [novedades del MDS50 cm](https://centrodedescargas.cnig.es/CentroDescargas/novedades?codSerie=MDS50).

### Productos derivados que consume SOLARIS

El procesador `scripts/lidar/process-pnoa-lidar.py` requiere PDAL y GDAL/COG y genera una cuadrícula común de 0,5 m para cada bloque NPC02:

- **DTM:** puntos de suelo (clase 2), interpolados localmente para reducir huecos.
- **DSM buildings:** edificios (clase 6) y estructuras/obstáculos fijos relevantes (por ejemplo, puentes, torres eléctricas, placas solares, aerogeneradores y antenas).
- **DSM vegetation:** clases de vegetación 3–5, separadas de los edificios. Se informa como posible oclusión vegetal, no como muro opaco.
- **Coverage mask:** celdas con retornos clasificados válidos. Un píxel sin retornos no se interpreta como cielo despejado.

Cada COG se comprueba con `gdalinfo`: CRS EPSG:25830, resolución 0,5 m, dimensiones y extensión espacial alineadas. El manifiesto registra la cobertura NPC02, el tile, el fichero LAZ de origen, SHA-256, límites UTM, resolución y URLs de las cuatro capas. El código de servidor rechaza CRS, resolución, manifiestos o hosts de COG no autorizados.

### Publicación y ejecución

No se procesa LAZ en una petición de usuario ni se almacenan nubes originales en Vercel. El operador descarga bloques NPC02 desde el catálogo oficial CNIG, ejecuta el procesador, publica únicamente los COG derivados en almacenamiento/CDN HTTPS y configura `PNOA_LIDAR_MANIFEST_URL` (y, si procede, `PNOA_LIDAR_ALLOWED_HOSTS`) en Vercel.

Las rutas `/api/lidar/analyse` y `/api/lidar/check-point` leen mediante rangos las ventanas de COG que intersectan el área consultada, montan un mosaico temporal de hasta 0,5 m y validan la continuidad de la máscara. El proceso tiene límites de tamaño y se limita inicialmente a EPSG:25830 y áreas pequeñas de España peninsular. Si no hay manifiesto o coverage para una zona, la interfaz utiliza el WCS existente de primera cobertura a 5 m y muestra la procedencia de ese fallback.

La comprobación de punto utiliza NPC02 sólo si el rayo completo tiene datos. Si falta continuidad, responde que no hay cobertura suficiente en vez de adivinar que el punto está iluminado. En el análisis de áreas, cada comprobación incompleta cae al prisma de edificio OSM y queda reflejada en el porcentaje de rayos LiDAR completos.

### Contraste con observaciones reales

La tarjeta de punto incluye botones para registrar `Veo sol` o `Veo sombra`. El servidor calcula la predicción NPC02 para el mismo punto e instante, y el navegador conserva localmente las dos etiquetas, las coordenadas, la hora, la resolución y el origen de la predicción. Se puede exportar el conjunto como CSV.

El script `scripts/lidar/validate-observations.py` calcula matriz de confusión, precisión, recall, especificidad, balanced accuracy y tasas de falso sol/falsa sombra, con desglose por fuente y resolución. Marca menos de 30 observaciones como muestra insuficiente para una primera revisión.

**No existen observaciones de campo pre-cargadas ni datos LAZ/C​​OG de Sevilla incluidos en el repositorio.** La ruta, el procesador y la herramienta de scoring están implementados, pero la cobertura NPC02 sólo se activa después de publicar los COG reales y configurar el manifiesto. La exactitud del modelo tampoco se puede afirmar hasta recoger, como mínimo, una muestra real y revisar condiciones de cielo despejado, orientación, fecha de vuelo y oclusiones externas (árboles, toldos, vehículos, mobiliario).

## Control adicional de alturas y extensiones de sombra

La conversión de alturas OSM reconoce unidades métricas, centímetros, milímetros, pies y pulgadas; rechaza valores compuestos o implausibles en vez de aceptar un prefijo numérico parcial. Para edificios sin altura ni plantas válidas, la estimación depende de la tipología: 3 m para pequeños anexos como garajes o cobertizos, 4 m para casas unifamiliares, 6 m para almacenes/edificios industriales y 5 m como valor genérico para el resto. Estas alturas se identifican como estimaciones. En edificios convencionales, una etiqueta `height` que supere 45 m o 8 m por planta frente a `building:levels` se considera una incoherencia extrema y se sustituye por la estimación por plantas; se preservan las tipologías verticales especiales (por ejemplo, torres y edificios religiosos). Las plantas se estiman a 3 m por nivel y sólo se aceptan números enteros. La altura de cubierta añadida se limita a 30 m y la altura combinada final a 300 m. Las sombras del mapa limitan la longitud horizontal a 1.800 m; la consulta de edificios se amplía con el mismo alcance máximo hacia el lado desde el que llega la luz. La comprobación de punto y el análisis de áreas evalúan si el rayo atraviesa el intervalo vertical entre la base elevada y la cubierta del edificio.

Las piezas geométricas de un mismo barrido se componen con opacidad de capa, no acumulando opacidad por cada pieza solapada. Esto evita que un mismo terreno se oscurezca repetidamente cuando dos cuadriláteros del mismo edificio coinciden.


**Cobertura UTM del WCS:** el endpoint numérico utiliza EPSG:25830 y limita las descargas aproximadamente a longitudes -6°…0°. Fuera de ese huso se mantiene el análisis OSM sin terreno LiDAR; no se proyectan coordenadas de otros husos con la transformación UTM 30.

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

OSM es útil como capa viva de contexto, pero las alturas inferidas a partir del número de plantas deben identificarse como estimaciones y nunca confundirse con observación LiDAR. Las teselas vectoriales agilizan la visualización inicial; no sustituyen a los datos geométricos detallados que necesita el modelo de sombras.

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

La interfaz permite activar dos capas oficiales de contexto y el análisis numérico de área solicita mallas directamente a servicios públicos del IGN/CNIG:

- **MDT numérico:** colección nacional de MDT LiDAR de primera cobertura, 5 m, EPSG:25830.
- **MDS numérico:** cobertura de superficie LiDAR de primera cobertura, 5 m. Incluye terreno y obstáculos; no separa con fiabilidad cada clase de objeto en el cálculo de sombras.
- **Mapa LiDAR visual:** WMTS nacional de primera cobertura, composición de sombreado, edificios, vegetación e hidrografía. Es una capa de contexto visual, no se usa como altura numérica.
- **Terreno visual:** WMTS MDT del IGN.
- **Tercera cobertura:** en Andalucía hay nube NPC02 publicada y MDS50 cm V1 publicado en diciembre de 2026. La V1 es provisional y procede de NPC01; la disponibilidad por hojas debe consultarse en el catálogo antes de usarla. La aplicación todavía no procesa esos COG de 0,5 m de manera directa.

Los WCS numéricos se consultan sólo cuando el usuario dibuja una zona, se limitan a un área pequeña, se cachean un día y tienen una alternativa automática basada en edificios OSM si fallan. Actualmente se ofrecen para la España peninsular en el huso UTM 30N. La salida numérica es una malla de 5 m: aporta terreno y obstáculos ausentes del OSM, pero no equivale a una simulación LiDAR de 0,5 m ni a una nube de puntos completa.

El análisis de zona:
- toma hasta 450 muestras de suelo dentro del polígono dibujado;
- excluye los puntos que caen dentro de huellas OSM conocidas;
- comprueba la visibilidad solar en el instante seleccionado;
- recorre el intervalo entre salida y puesta de sol en pasos de 30 minutos para estimar la media diaria y la fracción de muestras que acumulan al menos cuatro horas de sol;
- combina la superficie MDS/MDT, si está disponible, con el ray casting de edificios OSM.

Los porcentajes se calculan sobre puntos de muestreo y no son un levantamiento exacto del área útil. La malla de 5 m tampoco describe con detalle toldos, fachadas, árboles pequeños o mobiliario. El resultado debe seguir etiquetado como **estimación orientativa**.

Fuentes de los servicios: [MDT 5 m del IGN](https://api-coverages.idee.es/collections/EL.ElevationGridCoverage_25830_5_PB) · [Visualizadores PNOA-LiDAR](https://pnoa.ign.es/pnoa-lidar/visualizadores-y-servicios-web) · [especificaciones por cobertura](https://pnoa.ign.es/web/portal/pnoa-lidar/especificaciones-tecnicas) · [MDS 50 cm, tercera cobertura](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-superficies-mds50cm-tercera-cobertura).

## Integración disponible en SOLARIS

La interfaz permite activar dos capas oficiales de contexto y el análisis numérico de área solicita mallas a servicios públicos del IGN/CNIG:

- **MDT numérico:** MDT LiDAR de primera cobertura, 5 m, EPSG:25830.
- **MDS numérico:** superficie LiDAR de primera cobertura, 5 m. Incluye terreno y obstáculos, pero no identifica de forma fiable cada tipo de objeto.
- **Mapa LiDAR visual:** WMTS de primera cobertura, composición de sombreado, edificios, vegetación e hidrografía. Es una capa visual, no la altura numérica que utiliza el cálculo.
- **Terreno visual:** WMTS MDT del IGN.
- **Tercera cobertura:** Andalucía tiene la nube NPC02 publicada y el catálogo ya recoge MDS50 cm V1. La V1 es provisional y deriva de NPC01; los COG de 0,5 m deben descargarse, versionarse y reprocesarse antes de utilizarlos en el motor de sombras. SOLARIS todavía no los consume directamente.

Los WCS numéricos se consultan sólo cuando el usuario dibuja una zona, se limitan a áreas pequeñas, se cachean durante un día y tienen una alternativa automática basada en edificios OSM si fallan. En el mismo gesto se solicita una ventana local de edificios de 450 m alrededor del perímetro, en paralelo al terreno, para incluir posibles obstáculos que no aparecen en el encuadre del mapa. Actualmente se ofrecen para la España peninsular en UTM 30N. La malla numérica es de 5 m; no equivale a una simulación de 0,5 m ni a una nube de puntos completa.

El análisis de zona toma hasta 450 muestras de suelo dentro del polígono, excluye puntos dentro de huellas OSM conocidas, calcula la visibilidad solar en el instante seleccionado y recorre el día en pasos de 30 minutos para estimar horas medias de sol y la fracción de muestras con al menos cuatro horas de sol. El rayo de oclusión del análisis de áreas se limita a 400 m; el mapa general limita la longitud geométrica de las sombras a 1,8 km para evitar extensiones urbanas desproporcionadas a muy baja elevación. Combina la superficie MDS/MDT si está disponible con el ray casting de edificios OSM.

Los porcentajes representan puntos de muestreo, no un levantamiento exacto de superficie útil. La malla de 5 m no describe con detalle toldos, árboles pequeños, fachadas ni mobiliario. Los resultados siguen siendo **estimaciones orientativas**.

Fuentes oficiales:

[MDT 5 m del IGN](https://api-coverages.idee.es/collections/EL.ElevationGridCoverage_25830_5_PB) · [servicios web PNOA-LiDAR](https://pnoa.ign.es/pnoa-lidar/visualizadores-y-servicios-web) · [especificaciones oficiales](https://pnoa.ign.es/web/portal/pnoa-lidar/especificaciones-tecnicas) · [MDS 50 cm, tercera cobertura](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-superficies-mds50cm-tercera-cobertura).


## Control adicional de alturas y extensiones de sombra

La conversión de alturas OSM reconoce unidades métricas, pies y pulgadas; rechaza valores compuestos o implausibles en vez de aceptar un prefijo numérico parcial. Para edificios sin una altura válida se usa una estimación genérica coherente de 5 m, que se identifica como tal. Las plantas se estiman a 3 m por nivel y sólo se aceptan números enteros. Las sombras del mapa admiten alturas de edificios validadas hasta 300 m y limitan la longitud horizontal a 1.800 m; las consultas de edificios se amplían hacia el lado solar hasta ese alcance. No es un límite físico universal: es una decisión conservadora para el uso urbano del mapa. La comprobación de punto y el análisis de áreas evalúan si el rayo atraviesa el intervalo vertical entre `min_height` y la cubierta del edificio.

Las piezas geométricas de un mismo barrido se componen con opacidad de capa, no acumulando opacidad por cada pieza solapada. Esto evita que un mismo terreno se oscurezca repetidamente cuando dos cuadriláteros del mismo edificio coinciden.


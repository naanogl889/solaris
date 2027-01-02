# Buscar terrazas con sol o sombra

## Comportamiento

El panel **Encuentra una terraza** permite localizar bares, pubs, cafeterías y restaurantes cercanos que tienen mesas exteriores y estimar qué parte de su zona de terraza recibe sol directo a una fecha y hora determinadas.

- **Ahora** está seleccionado de inicio. La API captura el instante exacto cuando se pulsa el botón de búsqueda, incluidos segundos y milisegundos, y lo convierte a la hora local de Europe/Madrid para mostrarlo.
- **Día/hora** utiliza la fecha y hora elegidas en el visor solar principal.
- Los filtros permiten buscar sol, sombra o cualquier exposición; el radio se puede ajustar entre 500 m y 2 km.
- Los resultados aparecen en una lista y como marcadores en el mapa. Al seleccionar un resultado, el mapa se centra sobre el establecimiento.
- Se muestran cuatro estados: sol predominante, sombra predominante, sol y sombra (mixta), o sin datos suficientes.

## Fuentes de datos

La búsqueda consulta OpenStreetMap mediante Overpass API.

- Para encontrar establecimientos, usa `amenity=bar|pub|cafe|restaurant`.
- Para identificar mesas al aire libre, utiliza `outdoor_seating=*` y contempla valores habituales como `yes`, `terrace`, `patio`, `garden` o `separate`.
- También busca áreas dibujadas específicamente con `leisure=outdoor_seating`. Si una de estas áreas puede asociarse a un establecimiento cercano, se analiza su geometría.
- OpenStreetMap no siempre contiene la superficie exacta de la terraza. Si solo existe la etiqueta `outdoor_seating` en el establecimiento, se estudia un punto exterior cercano y se marca la localización como aproximada. No debe interpretarse como la posición real de cada mesa.

## Modelo solar

Para cada zona exterior se analizan hasta tres puntos repartidos en la geometría cartografiada. Cuando solo existe la etiqueta general del establecimiento, se analiza un punto aproximado junto al edificio.

1. Se calcula la posición solar con SunCalc para la fecha/hora local elegida.
2. La API intenta evaluar las líneas de visión con PNOA-LiDAR de tercera cobertura NPC02 a resolución nativa de 0,5 m, usando MDT, edificios, vegetación y máscara de cobertura.
3. Cuando no existe una línea LiDAR completa, se recurre al modelo de edificios de OpenStreetMap y sus alturas etiquetadas o estimadas.
4. La posible oclusión vegetal se informa por separado. No se mezcla con la sombra sólida de edificios.
5. Con un 70 % o más de muestras soleadas se clasifica como «sol»; con un 70 % o más de muestras sombreadas, como «sombra»; entre medias, «mixta». Si menos del 60 % de las muestras se pueden evaluar, se devuelve «sin datos».

## Límites importantes

- La calidad y cobertura de OpenStreetMap varía entre barrios. Una terraza no registrada no aparecerá en la búsqueda.
- El punto de análisis es aproximado cuando no existe un polígono o punto específico de `leisure=outdoor_seating`.
- El LiDAR no representa los cambios posteriores a su fecha de vuelo y no describe necesariamente toldos, sombrillas, pérgolas, cerramientos móviles ni mobiliario.
- La etiqueta «sol» o «sombra» es una estimación de la exposición del suelo/área muestreada, no una garantía de que una mesa concreta esté soleada.
- La búsqueda no verifica en tiempo real si el establecimiento está abierto; si OpenStreetMap contiene `opening_hours`, todavía no se utiliza para filtrar los resultados.
- Debe mostrarse siempre la fuente y el nivel de precisión del área exterior para no dar una falsa impresión de exactitud.

## API

`POST /api/terraces`

Parámetros JSON:
- `longitude`, `latitude`: centro de búsqueda.
- `radiusMeters`: de 300 a 2000 metros (la interfaz ofrece 500, 1000, 1500 y 2000).
- `dateTime`: instante ISO-8601; opcional. Si se omite, se usa `new Date()` en el servidor.

La respuesta incluye la hora consultada, la distancia, los porcentajes estimados de sol/sombra, la cobertura LiDAR, la fuente del modelo y si la localización de la terraza es cartografiada o aproximada.

## Validación

Las pruebas unitarias de `tests/terrace-search.test.ts` cubren etiquetas OSM comunes, áreas exteriores dibujadas y la clasificación de resultados soleados, sombreados, mixtos y no evaluables. La ejecución de la API con Overpass/COG debe probarse con ubicaciones reales, pues depende de servicios y cartografía externos.

# Validación geográfica NPC02 · Mairena del Aljarafe y Tomares

**Fecha de ejecución:** 29 de diciembre de 2026  
**Entorno:** Vercel Preview de la rama `ai/shadow-height-quality-2026-12-28`  
**Producto:** PNOA-LiDAR tercera cobertura, NPC02, EPSG:25830, 0,5 m  
**Estado:** validación técnica preliminar completada; observación de campo pendiente.

## Método

Se consultó el endpoint interno temporal de QA de la Preview. Cada caso usa un cuadrado de 15 × 15 m (225 m²), con un buffer de 400 m para el recorrido solar. El análisis incluye las huellas de edificios descargadas de OpenStreetMap y excluye sus interiores del muestreo de suelo, como hace el flujo de producción. Se hicieron dos análisis de insolación diaria para cada zona, a las 10:30 y 15:00 CET.

Los tiempos corresponden a consultas reales de Preview. Alguna llamada necesitó reintento por errores transitorios de Overpass/CDN; no se sustituyeron por resultados simulados.

### Significado de las métricas

- **Cobertura de terreno:** porcentaje de puntos de suelo elegibles (fuera de huellas OSM) con DTM y máscara de cobertura válidos.
- **Cobertura de rayos:** porcentaje de comprobaciones de línea de visión que pudieron recorrerse íntegramente con datos NPC02. Si un rayo no está completo, el análisis de área usa el prisma OSM y la métrica lo deja explícito.
- **Cobertura de muestras geométricas:** proporción aproximada del polígono que queda muestreable después de excluir huellas de edificios. No es cobertura LiDAR.
- **Sol ahora:** porcentaje de muestras de suelo que reciben sol directo en el instante indicado.
- **Horas medias:** promedio diario estimado por muestra, calculado en pasos de 30 minutos entre salida y puesta de sol. No cambia entre las dos horas de consulta porque resume el día completo.
- **Vegetación:** se recoge como potencial de oclusión de copa, no como muro opaco. La métrica se ha corregido para usar solo rayos vegetales completos como denominador y mostrar su cobertura por separado. En la repetición de Parque Central, el potencial de oclusión vegetal fue 52,0–55,2 % de los rayos vegetales completos, con cobertura de esos rayos del 85,3–100 %. Es potencial de copa, no sombra opaca confirmada.

## Resultados

| Zona | Municipio | Muestras elegibles | Cobertura geométrica | Cobertura terreno | Rayos NPC02 completos | Sol 10:30 | Sol 15:00 | Horas medias/día |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Bloques residenciales Ciudad Aljarafe | Mairena | 225 | 100,0 % | 100,0 % | 83,2–84,9 % | 100,0 % | 26,7 % | 4,48 |
| Trama residencial al suroeste de Metromar | Mairena | 225 | 100,0 % | 92,4 % | 89,0–89,3 % | 22,7 % | 7,6 % | 1,08 |
| Calle Navarro Caro (casco) | Tomares | 105 | 46,7 % | 76,2 % | 76,2 % | 1,0 % | 4,8 % | 0,19 |
| Plaza de la Constitución | Tomares | 225 | 100,0 % | 96,9 % | 96,8 % | 37,3 % | 21,8 % | 2,38 |
| Parque Central (coordenada corregida) | Mairena | 225 | 100,0 % | 100,0 % | 87,5–89,2 % | 100,0 % | 100,0 % | 9,05 |
| Parque Olivar del Zaudín | Tomares | 225 | 100,0 % | 100,0 % | 100,0 % | 100,0 % | 100,0 % | 9,50 |

**Corrección geográfica de Parque Central:** la primera coordenada de ensayo estaba desplazada respecto al punto publicado del parque. Se repitió el análisis en 37.34593, −6.05146; los resultados de la tabla y los tiempos corresponden a esta ubicación corregida. La ficha de ubicación sitúa el parque en Urb. Rivera de Porzuna, 16. **Importante sobre Navarro Caro:** el 46,7 % de cobertura geométrica se debe principalmente a que muchas muestras caen dentro de huellas de edificios y se excluyen antes del cálculo. No significa que solo el 46,7 % de la cuadrícula tenga datos LiDAR. De los 105 puntos de suelo restantes, el 76,2 % dispone de DTM válido. El punto central elegido para la comprobación puntual no tenía celda DTM válida y el endpoint se negó a emitir un resultado. Es un rechazo seguro, no un falso “sol” o “sombra”.

### Teselas y edificios consultados

| Zona | Teselas NPC02 leídas | Huellas OSM cargadas |
|---|---:|---:|
| Ciudad Aljarafe | 4 | 854 |
| Trama residencial al suroeste de Metromar | 4 | 46 |
| Navarro Caro | 2 | 143 |
| Plaza de la Constitución | 1 | 160 |
| Parque Central (coordenada corregida) | 4 | 186 |
| Olivar del Zaudín | 4 | 74 |

### Rendimiento observado

- Tiempo total de análisis por zona: aproximadamente **2,0–6,3 s**; Parque Central en la coordenada corregida respondió en 3,5–4,9 s.
- Lectura de COG para el mosaico: aproximadamente **1,9–4,4 s**.
- Cálculo del análisis de área: **3–158 ms**.
- La recuperación de COG es el principal coste de latencia; el cálculo geométrico/solar no lo es.
- Hubo respuestas 503 transitorias en algunas llamadas a Overpass/CDN; al reintentar secuencialmente los casos terminaron respondiendo. No se debe ocultar este comportamiento: se recomienda mantener el cacheado de edificios y observar errores de origen.

## Hallazgos y acciones

### 1. Casos con calidad alta

- **Plaza de la Constitución:** 96,9 % de cobertura del terreno y 96,8 % de rayos completos.
- **Olivar del Zaudín:** 100 % en ambos indicadores.
- **Trama residencial al suroeste de Metromar:** más del 92 % de terreno y alrededor del 89 % de rayos completos.

Son buenas zonas para iniciar una validación de campo, escogiendo puntos públicos y despejados.

### 2. Huecos prioritarios

- **Navarro Caro:** 76,2 % de cobertura del terreno y rayos. Requiere inspección espacial de la máscara de cobertura; probar puntos alternativos de acera/calzada, no solo el centro geométrico.
- **Ciudad Aljarafe:** cobertura del terreno completa, pero 83,2–84,9 % de rayos solares completos. **Parque Central (coordenada corregida):** terreno 100 % y 87,5–89,2 % de rayos completos. En ambos casos hay que localizar si los huecos están en el borde del buffer de 400 m o dentro de las propias teselas. El punto central de Parque Central fue rechazado por falta de cobertura continua del rayo, aunque el área sí se pudo analizar.
- No se debe rellenar una celda sin datos con “cielo despejado”. El sistema debe seguir marcando cobertura incompleta y usando el fallback OSM en áreas, o rechazando el punto cuando el rayo no pueda validarse.

### 3. Optimizaciones implementadas en la rama

- El manifiesto de dataset (referenciado a una revisión inmutable de Hugging Face) se cachea durante una hora en los endpoints de análisis.
- La lectura de COG está limitada a dos teselas simultáneas, con cuatro capas por tesela, para moderar las solicitudes Range.
- Las métricas de vegetación se han ajustado: el porcentaje potencial de sombra se calcula solo con rayos vegetales completos y se expone aparte la cobertura de dichos rayos.
- La interfaz aclara que la oclusión vegetal es potencial y filtrante, no una sombra opaca confirmada.

## Validación de campo: pendiente

No se han creado etiquetas de campo automáticas. Los resultados solares calculados no son observaciones humanas. La validación exige que una persona esté físicamente en el punto y pulse **Veo sol** o **Veo sombra** en el panel de punto de SOLARIS, en el mismo instante en que mira el suelo.

Protocolo recomendado:

1. Usar días despejados, sin nubosidad que altere la luz directa.
2. Elegir suelo público y accesible, evitando interiores de edificios y puntos debajo de copas, toldos, pérgolas o marquesinas para la puntuación del modelo de edificios.
3. Seleccionar el punto exacto en el mapa y registrar la observación inmediatamente. La API calcula la predicción LiDAR en ese momento; no se debe cambiar la hora después de pulsar. Para Parque Central se ha usado la referencia 37.34593, −6.05146; para Olivar del Zaudín, 37.36726, −6.05234.
4. Muestrear al menos cinco ubicaciones por tipología: bloques residenciales, patios abiertos, calle estrecha, plaza, parque urbano y arbolado. Repetir en mañana y tarde.
5. Exportar `solaris-observaciones-campo.csv` desde el mismo navegador donde se registraron las observaciones.
6. Ejecutar `python3 scripts/lidar/validate-observations.py --input solaris-observaciones-campo.csv --output informe-validacion-campo.json`.

El script informa de matriz de confusión, precisión, recall, especificidad, balanced accuracy y tasas de falso sol/falsa sombra. Las observaciones con posible oclusión vegetal se mantienen en el CSV pero se excluyen de la puntuación del modelo de edificios. Treinta observaciones son solo un umbral de revisión inicial, no una validación estadística final.

## Limitaciones

- Es una validación técnica de seis pequeñas ventanas, no una inspección exhaustiva de todas las 41 teselas.
- Los edificios usados para excluir suelo y como fallback proceden de OSM; sus huellas y alturas pueden estar incompletas o desactualizadas.
- LiDAR representa la fecha del vuelo y puede no reflejar reformas, podas, demoliciones o nuevos toldos.
- La posición solar de pruebas se fijó al 29 de diciembre de 2026 y no valida el comportamiento estacional anual.
- La predicción puntual que se muestra en los resultados es del instante de ejecución y no una observación de campo.

**Decisión:** la Preview puede seguir usándose para pruebas geográficas controladas. No se recomienda activar producción ni anunciar precisión validada hasta recopilar y puntuar observaciones de campo y revisar las zonas con rayos NPC02 incompletos.

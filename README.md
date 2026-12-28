# SOLARIS — El mapa del sol

SOLARIS es un visor geoespacial para explorar cómo incide el sol y cómo se proyectan las sombras en espacios urbanos. La primera zona de trabajo es Sevilla; la arquitectura se prepara para ampliar la cobertura al resto de España.

## Estado actual

**Fase 0.2 — Visor solar interactivo con comprobación puntual orientativa.**

- Interfaz web en español, adaptable a escritorio y móvil.
- Mapa 3D navegable con fecha y hora seleccionables.
- Posición solar calculada para fecha, hora y coordenadas locales de Europe/Madrid.
- Brújula celeste con azimut y elevación reales (norte arriba, este a la derecha y el cenit en el centro).
- Selector horario completo (00:00–23:45) y recorrido temporal en pasos de 15 minutos con transición animada del marcador solar.
- Luminosidad ambiental del mapa adaptada a la elevación solar; el indicador representa intensidad geométrica teórica, no superficie iluminada.
- Base cartográfica Positron de OpenFreeMap y edificios 3D desde el mismo origen vectorial OpenMapTiles, sin mezclar huellas de proveedores distintos ni esperar a Overpass.
- Consulta en segundo plano de huellas OSM mediante Overpass para las sombras y la comprobación puntual; los dos servidores se consultan en paralelo y las respuestas se cachean durante 30 minutos.
- Búsqueda de direcciones mediante Nominatim.
- Extrusión 3D de edificios, diferenciando alturas etiquetadas, alturas inferidas por plantas y alturas genéricas.
- Capa de sombra georreferenciada que barre cada huella de edificio según el vector solar, conservando mejor entrantes y patios que una envolvente convexa.
- Consulta ampliada de edificios hacia el lado desde el que llega la luz para captar sombras que entran desde fuera de la vista.
- Selección de cualquier punto del mapa: comprobación del rayo solar contra huellas de edificios y su altura estimada; distingue también cuando se pulsa sobre un edificio.
- Indicador visible de procedencia de altura de cada edificio: etiqueta OSM, número de plantas o altura genérica estimada.

## Precisión y limitaciones

Las sombras actuales son **orientativas**, no una simulación física de precisión. La capa del mapa barre la huella de cada edificio según el vector solar y conserva mejor sus entrantes y patios. El comprobador de un punto lanza un rayo hacia el Sol e intersecta las huellas OSM, comparando la altura del rayo con la del edificio. Ambos modelos suponen terreno plano y edificios de paredes verticales, y dependen de la precisión de las huellas y alturas disponibles.

Todavía no se incorporan:
- Árboles, vegetación, toldos, marquesinas ni mobiliario urbano.
- Modelos del terreno ni procesamiento PNOA LiDAR.
- Alturas de edificios contrastadas de forma sistemática.
- Ray casting contra un modelo de terreno, LiDAR, árboles, toldos, pérgolas y fachadas no verticales. El ray casting actual solo comprueba edificios OSM con paredes verticales.
- Porcentajes de superficie o mesas con sol.

Por tanto, el prototipo no debe utilizarse como garantía de insolación de una terraza concreta. La siguiente gran fase es integrar geometría y alturas de alta resolución y validar el resultado frente a ubicaciones reales.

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

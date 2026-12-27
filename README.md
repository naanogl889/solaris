# SOLARIS — El mapa del sol

SOLARIS es un visor geoespacial para explorar la incidencia del sol y las sombras en espacios urbanos. La primera etapa se centra en Sevilla; la arquitectura se prepara para ampliar cobertura al resto de España.

## Estado del proyecto

**Fase inicial:** fundación del producto y prototipo interactivo.

- Interfaz web en español, adaptable a móvil y escritorio.
- Mapa interactivo con selección de fecha y hora.
- Cálculo de posición solar para la ubicación seleccionada.
- Capa demostrativa de sombras aproximadas a partir de edificios disponibles en OpenStreetMap.
- Preparación para sustituir la estimación por geometría urbana de alta resolución (PNOA LiDAR, Catastro y datos validados).

> Importante: las sombras del prototipo son orientativas. La precisión de una terraza concreta depende de la disponibilidad y calidad de edificios, alturas, árboles, toldos, marquesinas y terreno. La interfaz no debe presentar resultados estimados como mediciones verificadas.

## Desarrollo local

Requiere Node.js 20 o superior.

```bash
npm install
npm run dev
```

Abre http://localhost:3000.

## Tecnologías

- Next.js + TypeScript
- Tailwind CSS
- MapLibre GL
- SunCalc para posición solar inicial
- OpenStreetMap / Overpass para datos urbanos de demostración

## Próximas fases

1. Validar experiencia y cálculos solares en Sevilla.
2. Incorporar geometría de edificios y alturas contrastadas.
3. Procesar datos LiDAR y terreno para sombras mediante oclusión geométrica.
4. Añadir catálogo de terrazas y estimación de superficie/mesas con sol.
5. Escalar cobertura y optimizar rendimiento.

## Datos y atribución

Los datos de OpenStreetMap están sujetos a la licencia ODbL y requieren atribución. Los conjuntos oficiales del IGN/CNIG y Catastro deberán integrarse respetando sus condiciones específicas de uso y atribución.

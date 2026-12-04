# Laboratorio Virtual del Automóvil

Dos simuladores en el navegador para entender cómo se comporta un coche de competición: cómo trabaja el chasis en pista y cómo lo empuja el aire.

**Pruébalo:** [vehicle-lab.netlify.app](https://vehicle-lab.netlify.app)

## Módulos

**VD-Sim · Dinámica vehicular**
Monoplaza de fórmula en un trazado inspirado en el Circuit de Barcelona-Catalunya.
- Modelo de 14 grados de libertad a 1 kHz, neumático Pacejka y aerodinámica según la altura
- Setup editable con explicación de cada cambio y optimizador genético
- Telemetría, editor de trazada y piloto automático ajustable curva a curva

**AeroLab · Aerodinámica**
Túnel de viento numérico que calcula en la tarjeta gráfica.
- CFD 2D en tiempo real (Lattice Boltzmann) con Cp, separación, barridos y comparaciones
- Importación de modelos STL/OBJ (por ejemplo, desde CATIA): corte 2D o CFD 3D con WebGPU
- Ala 3D por red de vórtices con efecto suelo

**Del túnel a la pista.** Un alerón diseñado en AeroLab se exporta como un mapa de carga y resistencia en función de la altura, y VD-Sim lo monta en el coche. La altura del alerón sigue al chasis, incluido el cabeceo en frenada.

## Prácticas guiadas

11 prácticas (6 de dinámica vehicular y 5 de aerodinámica) con el método *predice, simula y explica*. Cada práctica se comprueba con la propia simulación, corrige las preguntas al momento y termina con un informe. Incluye un modo profesor con la guía y las soluciones.

## Validación y límites

La física está verificada con tests (`vdsim/tests.html` y `aerolab/tests.html`). Las cifras son estimaciones: sirven para entender tendencias y causas, no para predecir los valores exactos de un coche real. El CFD trabaja a números de Reynolds bajos; las prácticas explican cuándo y por qué se aparta de la teoría.

## Requisitos

Chrome o Edge actualizados. El CFD necesita WebGL2 y el CFD 3D, además, WebGPU. Funciona mejor con tarjeta gráfica dedicada.

## Ejecutarlo en local

Es una web estática sin dependencias de compilación. Los módulos JavaScript no se cargan abriendo el archivo directamente, así que hace falta un servidor local, por ejemplo:

```
python -m http.server
```

y abrir `http://localhost:8000`.

## Autor

Arnau Buldó Villanueva, estudiante del Grau en Enginyeria de l'Automoció (UVic).
Programado con ayuda de IA (Claude). El planteamiento físico, la validación y el diseño de las prácticas son míos.

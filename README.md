# Go a ciegas

Web-app para aprender a jugar al Go a la ciega en 9x9.

## Publicar
Sube todos estos archivos a la raíz del repositorio y activa GitHub Pages desde la rama `main`.

## Modificar
El código está en `fuente/`. Para compilarlo hace falta clonar web-katrain y ejecutar, dentro de `fuente/`:

    npm install
    npx esbuild src/app.ts --bundle --minify --format=iife --outfile=../app.js
    npx esbuild src/engine.ts --bundle --minify --format=iife --alias:wk=RUTA/web-katrain/src --outfile=../engine.js

Los cambios de la interfaz están en `index.html` (`fuente/src/page.html` es la versión sin cabecera).

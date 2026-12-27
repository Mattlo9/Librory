# Librory

**Librory** es una biblioteca personal de escritorio _local-first_ para organizar, leer y estudiar libros, papers, artículos y material de estudio. Construida con **Tauri v2**, **React**, **TypeScript** y **SQLite**.

> Tus archivos, notas y estadísticas viven en tu propio equipo, sin cuentas obligatorias ni dependencia de la nube.

![Vista principal de Librory](docs/screenshot.webp)

---

## Características principales

- **Gestión de biblioteca**: Importa archivos **PDF** y **EPUB** arrastrando y soltando o desde el explorador, con extracción automática de portadas (y portadas tipográficas cuando no hay imagen).
- **Lector integrado**: Lee tus **PDFs** y **EPUBs** directamente dentro de la aplicación mediante streaming local (`librory-book://`), con motor modular `@embedpdf/engine` + `@embedpdf/react` y parseo nativo en Rust.
- **Organización flexible**: Clasifica tu material con **estanterías jerárquicas**, **etiquetas**, **favoritos**, vista en cuadrícula o lista, acciones en lote y paleta de comandos rápida.
- **Subrayados, notas y flashcards**: Guarda _highlights_ anclados por página o capítulo, redacta notas con vista previa en Markdown (con exportación a **Obsidian**) y repasa tarjetas de estudio **SM-2** exportables en TSV para **Anki**.
- **Búsqueda full-text (FTS5)**: Busca dentro del contenido completo de libros PDF/EPUB (con compresión **Zstandard** en SQLite e índice FTS5 `contentless_delete=1`), notas, subrayados y flashcards con paginación incremental y filtros combinados.
- **Enfoque y estadísticas**: Incluye temporizador **Pomodoro**, registro de sesiones de estudio, mapa de calor de actividad y métricas de lectura.
- **Privado y local-first**: Base de datos local en **SQLite** (con respaldo en línea mediante `rusqlite::backup`) y archivos almacenados en el directorio de datos de la aplicación.
- **Temas**: Interfaz adaptable con soporte de temas claro y oscuro.
- **Actualizaciones automáticas**: Comprobación, descarga e instalación de nuevas versiones directamente desde la aplicación.

---

## Estadísticas y seguimiento

Sigue tu constancia diaria con el temporizador **Pomodoro**, el mapa de calor anual y las métricas de progreso de tu biblioteca:

![Resumen de estudio y mapa de calor Pomodoro en Librory](docs/screenshot-stats-study.webp)

![Métricas de lectura, libros en progreso y distribución en Librory](docs/screenshot-stats-reading.webp)

---

## Descarga e instalación

Puedes descargar el instalador más reciente desde la sección de **[Releases](https://github.com/Mattlo9/Librory/releases)**. A partir de `v0.2.1`, Librory incluye un actualizador automático integrado para recibir nuevas versiones sin volver a descargar la aplicación manualmente.

### Aviso de seguridad del sistema operativo

Mientras la aplicación no cuente con certificados comerciales de firma digital, tu sistema operativo puede mostrar una advertencia al instalarla por primera vez:

- **Windows (SmartScreen)**: Haz clic en **Más información** → **Ejecutar de todas formas**.
- **macOS (Gatekeeper)**: Si indica que el desarrollador no está verificado, abre la app con clic derecho → **Abrir**, o elimina el atributo de cuarentena desde la terminal si corresponde.

---

## Compilar desde el código fuente

### Requisitos previos

- [Bun](https://bun.sh/)
- [Rust](https://www.rust-lang.org/tools/install) (toolchain estable)
- [Dependencias del sistema de Tauri v2](https://v2.tauri.app/start/prerequisites/) (en Windows: WebView2 y Visual Studio C++ Build Tools)

### Pasos

1. Clona el repositorio:

   ```bash
   git clone https://github.com/Mattlo9/Librory.git
   cd Librory
   ```

2. Instala las dependencias:

   ```bash
   bun install
   ```

3. Ejecuta la aplicación en modo desarrollo:

   ```bash
   bun run tauri dev
   ```

4. Genera los instaladores de producción:
   ```bash
   bun run tauri build
   ```
   Los instaladores generados aparecerán en `src-tauri/target/release/bundle/`.

### Otros comandos útiles

```bash
bun run lint                        # Revisión estática con Oxlint
bun run fmt:check                   # Verificar formato con Bun (bun fmt)
bun run check                       # Verificación de tipos con Bun (bun check)
bun test                            # Ejecutar pruebas unitarias con Bun
bun scripts/verify-ipc-contract.mjs # Verificar simetría IPC entre Rust y TS
cargo test --locked --manifest-path src-tauri/Cargo.toml   # Pruebas del backend Rust
```

---

## Stack tecnológico

- **Desktop & Backend**: [Tauri v2](https://v2.tauri.app/), Rust, SQLite directo (`rusqlite` WAL + FTS5 + `backup`), compresión `zstd` y parser EPUB nativo (`zip` + `quick-xml`)
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Radix UI
- **Estado y datos**: Zustand, TanStack Query
- **Lectura de documentos**: `@embedpdf/engine`, `@embedpdf/react`, streaming HTTP Range/asset mediante protocolo `librory-book://` y `CSS.highlights`

---

## Estructura del proyecto

```text
Librory/
├── scripts/           # Verificación de contrato IPC y smoke-check de bundles dist
├── src/
│   ├── components/    # Componentes de interfaz reutilizables y banner de actualizaciones
│   ├── features/      # Módulos (library, reader, highlights, notes, flashcards, shelves, pomodoro, stats, search)
│   ├── services/      # Repositorios SQLite tipados, importación y procesamiento PDF/EPUB
│   └── store/         # Estado global (UI, Pomodoro, indexación y updater)
└── src-tauri/
    ├── migrations/    # Migraciones de SQLite (001–016)
    └── src/           # Comandos Rust, protocolo `librory-book://`, EPUB, SRS, respaldos y exportación
```

---

## Licencia

Este proyecto se distribuye bajo la licencia **MIT**. Consulta el archivo [LICENSE](LICENSE) para más detalles.

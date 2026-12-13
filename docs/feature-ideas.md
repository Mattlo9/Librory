# Ideas de Features para Librory

Propuestas de funcionalidades futuras para **Librory** (base actual `v0.2.2`), pensadas para aprovechar su arquitectura *local-first* (Tauri v2, React, TypeScript, SQLite + FTS5) sin perder simplicidad ni privacidad.

---

## 1. Lectura y estudio activo

- **Repaso diario y Flashcards (SRS) desde subrayados**
  - Modo de repaso diario (estilo Readwise) que presente una selección diaria de *highlights* guardados.
  - Conversión de cualquier subrayado en tarjeta de repetición espaciada (algoritmo SM-2 o FSRS almacenado en SQLite).
  - Exportación compatible con **Anki** (`.csv` / `.apkg`).

- **Búsqueda full-text dentro del contenido de los libros**
  - Indexar en segundo plano el texto extraído por página (PDF) o capítulo (EPUB) usando **SQLite FTS5** (ya presente para ítems, notas y subrayados).
  - Permitir búsquedas globales del tipo *"¿en qué libro leí sobre X?"* y abrir el lector directamente en la página o capítulo coincidente.

- **Guardar artículos web offline (*Read-it-later* local)**
  - Aprovechar el tipo `article` ya definido en `src/types/domain.ts`.
  - Pegar una URL para descargar, limpiar en modo lectura y guardar el artículo localmente (HTML/EPUB) junto al resto de la biblioteca.

- **Marcadores (*Bookmarks*) y vista paralela**
  - Guardar páginas o capítulos de referencia rápida sin necesidad de crear un subrayado.
  - Vista dividida o pestañas en el lector para consultar dos documentos a la vez o trabajar con una nota larga al lado de un paper.

- **Diccionario y traducción rápida al seleccionar texto**
  - Integrar en el menú contextual de selección del lector (junto a los colores de subrayado y envío a notas) una consulta rápida de definición o traducción.

---

## 2. Notas y gestión del conocimiento (PKM)

- **Autocompletado de `[[wikilinks]]` y panel de Backlinks**
  - Aprovechar el soporte existente de wikilinks (`WIKILINK_RE` en `src/features/notes/components/NotesView.tsx`) para sugerir notas y libros al escribir `[[`.
  - Mostrar un panel de **menciones entrantes (*backlinks*)** al pie de cada nota y en la ficha de cada libro.

- **Compilar subrayados de un libro en una nota**
  - Añadir una acción directa para agrupar todos los *highlights* de un recurso (ordenados por página o capítulo) en una sola nota Markdown editable o exportable mediante `src/features/notes/lib/obsidianExport.ts`.

- **Plantillas de notas**
  - Plantillas predefinidas o personalizables al crear una nota (ej. *Resumen de libro*, *Ficha de paper académico*, *Método Cornell*).

---

## 3. Biblioteca, metadatos y organización

- **Enriquecimiento bajo demanda de metadatos (ISBN / DOI / arXiv)**
  - Botón opcional en `src/features/library/components/ItemInspectorModal.tsx` para consultar APIs públicas (Open Library, Crossref, arXiv) solo cuando el usuario lo solicite, completando autor, año, sinopsis y portada en alta resolución.

- **Citas bibliográficas, fechas de lectura y calificación**
  - Campos opcionales para rating (1–5 estrellas), año de publicación y fechas de inicio/finalización (`started_at` / `finished_at`).
  - Botón de **"Copiar cita"** en formatos APA, MLA y BibTeX (especialmente útil para `paper`).

- **Más opciones de ordenamiento y Estanterías Inteligentes (*Smart Shelves*)**
  - Ampliar `SortOption` (actualmente creación descendente, título y autor) con: *última lectura*, *porcentaje de progreso* y *cantidad de páginas*.
  - Estanterías dinámicas basadas en filtros guardados (ej. *"Papers sin leer con etiqueta IA"*).

- **Carpeta vigilada (*Watched Folder*)**
  - Seleccionar un directorio local (ej. `Descargas/Lecturas`) para importar automáticamente nuevos PDFs y EPUBs al `Inbox`, aprovechando la deduplicación por `file_hash`.

- **Soporte para más formatos e importadores**
  - Lectura nativa de archivos **Markdown (`.md`)**, cómics/manga (**CBZ/CBR**) e importación de subrayados desde **Kindle (`My Clippings.txt`)**.

---

## 4. Productividad, hábitos y estadísticas

- **Metas de lectura y enfoque**
  - Objetivo diario/semanal de minutos Pomodoro y meta anual de libros terminados, con indicadores de cumplimiento en `StatsView`.

- **Tiempo estimado restante por libro**
  - Cruzar el ritmo de páginas avanzadas con el historial de sesiones Pomodoro para estimar el tiempo restante de lectura de cada libro en curso.

- **Sonidos ambientales offline en el Pomodoro**
  - Ampliar `src/features/pomodoro/lib/pomodoroSound.ts` usando la Web Audio API para generar ruido blanco, marrón o lluvia suave sin añadir archivos pesados ni dependencias externas.

---

## 5. Respaldo, configuración e IA local (*Local-first*)

- **Backup y restauración completa (`.zip`) + ruta de biblioteca configurable**
  - Exportar e importar un paquete portátil con la base SQLite, los archivos almacenados y las portadas.
  - Permitir elegir la carpeta de almacenamiento de la biblioteca para facilitar la sincronización manual con servicios como Syncthing, iCloud o OneDrive.

- **Pantalla dedicada de Ajustes (*Settings*)**
  - Centralizar configuración de directorio de datos, atajos de teclado, idioma (i18n ES/EN), duraciones por defecto del Pomodoro y diagnóstico de base de datos (exponiendo herramientas ya existentes como `db_check_health` en `src-tauri/src/lib.rs`).

- **Asistente IA local opcional (Ollama / LM Studio)**
  - Integración opt-in contra un endpoint local para resumir capítulos, explicar pasajes seleccionados o generar flashcards a partir de subrayados sin enviar datos a terceros.

---

## Priorización sugerida para una `v0.3`

1. **Backup / Restauración + Ajustes**: clave para dar seguridad al usuario en una aplicación sin nube.
2. **Búsqueda full-text dentro de PDFs y EPUBs**: diferencial fuerte sobre bibliotecas tradicionales.
3. **Metas de estudio/lectura + nuevos criterios de ordenamiento**: esfuerzo moderado y alto impacto diario.
4. **Autocompletado de `[[wikilinks]]`, Backlinks y compilación de subrayados a nota**: cierra el flujo lectura → conocimiento.
5. **Repaso diario / Flashcards de subrayados**: fomenta el hábito diario de volver a la aplicación.

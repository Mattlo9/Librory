import type { CreateNoteInput } from '@/types/domain';

export type NoteTemplateId =
  | 'blank'
  | 'book-summary'
  | 'academic-paper'
  | 'cornell'
  | 'technical-zettel';

export interface NoteTemplate {
  id: NoteTemplateId;
  name: string;
  description: string;
  defaultTitle: string;
  defaultFolder: string;
  defaultTags: string[];
  content: string;
}

export const NOTE_TEMPLATES: readonly NoteTemplate[] = [
  {
    id: 'blank',
    name: 'Nota en blanco',
    description: 'Lienzo libre en Markdown.',
    defaultTitle: 'Nueva nota',
    defaultFolder: '',
    defaultTags: [],
    content: '',
  },
  {
    id: 'book-summary',
    name: 'Resumen de libro',
    description: 'Tesis, ideas clave, citas y acciones.',
    defaultTitle: 'Resumen — ',
    defaultFolder: 'Lecturas',
    defaultTags: ['lectura', 'resumen'],
    content: `# Resumen del libro

**Autor:** 
**Fecha de lectura:** 
**Valoración:** /5

## Idea central en 3 frases


## Ideas principales
- 
- 
- 

## Citas destacadas
> 

## Conexiones con otras lecturas
- [[Nota relacionada]]

## Acciones o aprendizajes aplicables
- [ ] 
`,
  },
  {
    id: 'academic-paper',
    name: 'Ficha de paper académico',
    description: 'Problema, metodología, resultados y crítica.',
    defaultTitle: 'Paper — ',
    defaultFolder: 'Papers',
    defaultTags: ['paper', 'investigacion'],
    content: `# Ficha de paper académico

**Autores:** 
**Año / Publicación:** 
**DOI / Enlace:** 

## Problema de investigación


## Hipótesis o pregunta clave


## Metodología


## Resultados principales
- 
- 

## Limitaciones y crítica personal


## Trabajo futuro / Referencias relacionadas
- [[Paper o concepto relacionado]]
`,
  },
  {
    id: 'cornell',
    name: 'Método Cornell',
    description: 'Preguntas guía, apuntes y síntesis final.',
    defaultTitle: 'Cornell — ',
    defaultFolder: 'Estudio',
    defaultTags: ['cornell', 'estudio'],
    content: `# Apuntes — Método Cornell

**Tema:** 
**Fuente:** 

## Preguntas clave / Pistas
- ¿Qué?
- ¿Por qué importa?
- ¿Cómo se aplica?

## Notas principales
- 
- 
- 

## Resumen
Escribe en 3-5 líneas la síntesis con tus propias palabras.

## Repaso
- [ ] Revisar en 24 horas
- [ ] Convertir ideas clave en flashcards
`,
  },
  {
    id: 'technical-zettel',
    name: 'Concepto técnico (Zettel)',
    description: 'Nota atómica con definición, ejemplo y enlaces.',
    defaultTitle: 'Concepto — ',
    defaultFolder: 'Zettelkasten',
    defaultTags: ['zettel', 'concepto'],
    content: `# Concepto técnico

## Definición con mis palabras


## Por qué importa / Cuándo usarlo


## Ejemplo mínimo o esquema
\`\`\`text
// Añade un ejemplo concreto o pseudocódigo
\`\`\`

## Matices y errores frecuentes
- 

## Enlaces relacionados
- **Padre:** [[Tema principal]]
- **Relacionados:** [[Concepto relacionado]]
- **Fuente:** [[Libro o paper]]
`,
  },
];

export function getNoteTemplateById(id: NoteTemplateId): NoteTemplate {
  return NOTE_TEMPLATES.find((template) => template.id === id) ?? NOTE_TEMPLATES[0]!;
}

/**
 * Builds a `CreateNoteInput` from a predefined Spanish note template.
 * Explicit `folder` overrides the template default when provided.
 */
export function buildCreateNoteInputFromTemplate(
  templateId: NoteTemplateId,
  options?: {
    folder?: string;
    itemId?: string | null;
    title?: string;
  },
): CreateNoteInput {
  const template = getNoteTemplateById(templateId);
  const resolvedTitle = options?.title?.trim() || template.defaultTitle;
  const resolvedFolder =
    options?.folder !== undefined ? options.folder : template.defaultFolder;

  return {
    title: resolvedTitle,
    content: template.content,
    folder: resolvedFolder,
    tags: [...template.defaultTags],
    item_id: options?.itemId ?? null,
  };
}

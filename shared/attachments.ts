/** Pictures the agents can look at. Any other file is read as a document. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const isPicture = (file: { mediaType: string }): boolean => PICTURE_TYPES.includes(file.mediaType)

/** What the file picker offers (any text file can be dropped in as well). */
export const DOCUMENT_ACCEPT = '.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.log,.html,.rst,.ini,.toml,.sql'

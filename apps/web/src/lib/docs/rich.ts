/** Escapes text and turns `inline code` spans into <code> elements. Input is trusted dictionary text. */
export const rich = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

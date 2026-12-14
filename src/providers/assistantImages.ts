/** @license Apache-2.0 */
const MAX_BASE64_CHARS = 16 * 1024 * 1024;
const MAX_IMAGES = 4;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

/** OpenAI-compatible replies carry image_url parts in content or in a separate images array. */
export function assistantOutput(message: unknown, imageUrls: string[]): string {
  const output = record(message);
  if (!output) return '';
  let retained = imageUrls.reduce((total, url) => total + url.length, 0);
  const addImage = (part: Record<string, unknown>) => {
    if (imageUrls.length >= MAX_IMAGES) return;
    const url = record(part.image_url)?.url;
    if (typeof url !== 'string' || url.length + retained > MAX_BASE64_CHARS ||
      !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i.test(url) || imageUrls.includes(url)) return;
    imageUrls.push(url);
    retained += url.length;
  };
  const text: string[] = [];
  if (Array.isArray(output.content)) {
    for (const item of output.content) {
      const part = record(item);
      if (part?.type === 'text' && typeof part.text === 'string') text.push(part.text);
      else if (part?.type === 'image_url') addImage(part);
    }
  }
  if (Array.isArray(output.images)) {
    for (const item of output.images) {
      const part = record(item);
      if (part) addImage(part);
      if (imageUrls.length === MAX_IMAGES) break;
    }
  }
  return typeof output.content === 'string' ? output.content : text.join('');
}

export function generatedImageContent(content: string, imageUrls: readonly string[]): string {
  return imageUrls.length && !content.trim() ? '[Generated image]' : content;
}

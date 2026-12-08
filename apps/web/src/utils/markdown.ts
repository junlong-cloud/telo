import { marked } from 'marked';

marked.setOptions({
  gfm: true,
  breaks: true
});

function sanitizeHtml(html: string): string {
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return html;
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const forbidden = doc.querySelectorAll('script, iframe, object, embed, style, link, meta, form');
  forbidden.forEach((node) => node.remove());

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT);
  let current = walker.nextNode() as HTMLElement | null;
  while (current) {
    const attrs = Array.from(current.attributes);
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on')) {
        current.removeAttribute(attr.name);
        continue;
      }
      if ((name === 'href' || name === 'src' || name === 'action') && val.startsWith('javascript:')) {
        current.removeAttribute(attr.name);
      }
    }
    if (current.tagName === 'A') {
      current.setAttribute('target', '_blank');
      current.setAttribute('rel', 'noopener noreferrer');
    }
    current = walker.nextNode() as HTMLElement | null;
  }

  return doc.body.innerHTML;
}

export function renderMarkdown(markdown: string): string {
  if (!markdown) return '';
  const raw = marked.parse(markdown, { async: false });
  return sanitizeHtml(typeof raw === 'string' ? raw : '');
}

import React, { useEffect, useMemo, useRef } from 'react';
import { renderMarkdown } from '../utils/markdown';
import { extractInlineFileRef } from '../utils/deliverables';

interface RichMarkdownProps {
  content: string;
  onClickFileRef?: (fileName: string) => void;
  onClickWikiRef?: (wikiTitle: string) => void;
  onClickCitation?: (citation: string, surroundingQuote?: string) => void;
  onCopySuccess?: (label: string) => void;
}

/**
 * Enhances sanitized Markdown HTML with semantic visual pills:
 * - `/command` -> monospace command pill
 * - `@Wiki:标题` -> clickable violet Wiki badge
 * - `@助手名` -> subtle blue member badge
 * - `[出处：...]` -> clickable citation chip
 * - inline file references (`xxx.docx`/`.xlsx`/`.pptx`/`.pdf`/`.md`/`.html`/`.csv`/`.png`) -> clickable file chip
 * - external links -> marked with external arrow styling
 * - tables & code blocks -> wrapped with copy buttons
 */
function enhanceMarkdownHtml(rawHtml: string): string {
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') return rawHtml;
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');

  // 1. Style external links with clean arrow indicator; intercept local/relative file links for sidebar preview
  doc.querySelectorAll('a[href]').forEach((a) => {
    const href = (a.getAttribute('href') || '').trim();
    if (/^https?:\/\//i.test(href)) {
      a.classList.add('telo-ext-link');
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      return;
    }
    if (!href || /^(?:mailto:|tel:|#|\/api\/)/i.test(href)) return;
    let decodedHref = href;
    try {
      decodedHref = decodeURIComponent(href);
    } catch {
      // keep raw href
    }
    const candidate = extractInlineFileRef(decodedHref) || extractInlineFileRef(a.textContent || '');
    if (candidate) {
      const ext = candidate.slice(candidate.lastIndexOf('.') + 1).toLowerCase();
      a.classList.add('telo-tok-file', `ext-${ext}`);
      a.setAttribute('data-file-ref', candidate);
      a.setAttribute('title', `点击在右侧边栏预览 ${candidate}`);
      a.removeAttribute('target');
    }
  });

  // 2. Wrap tables in rounded scrollable container with a copy button
  doc.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('telo-md-table-wrap')) return;
    const wrap = doc.createElement('div');
    wrap.className = 'telo-md-table-wrap';
    const bar = doc.createElement('div');
    bar.className = 'telo-md-table-bar';
    bar.innerHTML = '<span>结构化表格</span><button type="button" class="telo-md-copy-btn" data-copy="table">复制表格</button>';
    const scroller = doc.createElement('div');
    scroller.className = 'telo-md-table-scroll';
    table.parentNode?.insertBefore(wrap, table);
    scroller.appendChild(table);
    wrap.appendChild(bar);
    wrap.appendChild(scroller);
  });

  // 3. Wrap fenced code blocks with copy button
  doc.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('telo-md-code-wrap')) return;
    const code = pre.querySelector('code');
    const langMatch = code?.className.match(/language-([\w+-]+)/);
    const lang = langMatch ? langMatch[1] : 'code';
    const wrap = doc.createElement('div');
    wrap.className = 'telo-md-code-wrap';
    const bar = doc.createElement('div');
    bar.className = 'telo-md-code-bar';
    bar.innerHTML = `<span>${lang}</span><button type="button" class="telo-md-copy-btn" data-copy="code">复制</button>`;
    pre.parentNode?.insertBefore(wrap, pre);
    wrap.appendChild(bar);
    wrap.appendChild(pre);
  });

  // 3.5. Merge Markdown bold/italic wrapped citations like:
  //   - `出处：**《文档名》**` -> `<p>出处：<strong>《文档名》</strong></p>`
  //   - `**出处**：《文档名》` -> `<p><strong>出处</strong>：《文档名》</p>`
  //   - `**出处：《文档名》**` -> `<p><strong>出处：《文档名》</strong></p>`
  const CITE_PREFIX_TAIL_RE = /(出处|来源|引自|参考)[：:]\s*$/;
  const CITE_BOOK_OR_FILE_RE =
    /^(?:[《「『][^》」』]{2,90}[》」』]|[\u4e00-\u9fa5A-Za-z0-9_()（）《》\s.-]{2,80}\.(?:pdf|docx?|xlsx?|pptx?|md|txt|csv|html?))$/i;
  const CITE_LABEL_ONLY_RE = /^(出处|来源|引自|参考)[：:]?\s*$/;
  const CITE_FOLLOW_BOOK_RE =
    /^[：:]?\s*([《「『][^》」』]{2,90}[》」』]|[\u4e00-\u9fa5A-Za-z0-9_()（）《》\s.-]{2,80}\.(?:pdf|docx?|xlsx?|pptx?|md|txt|csv|html?))/i;

  const makeCiteSpan = (rawText: string) => {
    const span = doc.createElement('span');
    span.className = 'telo-tok-cite';
    span.setAttribute('data-cite-raw', rawText);
    span.setAttribute('role', 'button');
    span.setAttribute('tabindex', '0');
    span.setAttribute('title', '点击在右侧边栏查看原文并高亮出处');
    span.textContent = rawText.startsWith('[') && rawText.endsWith(']') ? rawText.slice(1, -1) : rawText;
    return span;
  };

  doc.querySelectorAll('strong, em').forEach((el) => {
    if (el.closest('code, pre, a, button, .telo-md-table-bar, .telo-md-code-bar, .telo-tok-cite')) return;
    const elText = (el.textContent || '').trim();
    if (!elText) return;

    // Case A: TextNode("出处：") + <strong>《文档名》</strong>
    const prev = el.previousSibling;
    if (prev && prev.nodeType === Node.TEXT_NODE && CITE_BOOK_OR_FILE_RE.test(elText)) {
      const prevVal = prev.nodeValue || '';
      const pm = prevVal.match(CITE_PREFIX_TAIL_RE);
      if (pm) {
        const prefixLabel = pm[1] || '出处';
        prev.nodeValue = prevVal.slice(0, prevVal.length - pm[0].length);
        const span = makeCiteSpan(`${prefixLabel}：${elText}`);
        el.parentNode?.replaceChild(span, el);
        return;
      }
    }

    // Case B: <strong>出处</strong> + TextNode("：《文档名》...")
    const next = el.nextSibling;
    if (next && next.nodeType === Node.TEXT_NODE && CITE_LABEL_ONLY_RE.test(elText)) {
      const nextVal = next.nodeValue || '';
      const nm = nextVal.match(CITE_FOLLOW_BOOK_RE);
      if (nm && nm[1]) {
        const prefixLabel = elText.replace(/[：:]\s*$/, '');
        next.nodeValue = nextVal.slice(nm[0].length);
        const span = makeCiteSpan(`${prefixLabel}：${nm[1]}`);
        el.parentNode?.replaceChild(span, el);
        return;
      }
    }
  });

  // 3.6. Upgrade inline `<code>` filename spans (never inside `<pre>` code blocks) into clickable file links
  doc.querySelectorAll('code').forEach((codeEl) => {
    if (codeEl.closest('pre, a, button, .telo-md-table-bar, .telo-md-code-bar, .telo-tok-cite, .telo-tok-file')) {
      return;
    }
    const rawCodeText = (codeEl.textContent || '').trim();
    const matchedFile = extractInlineFileRef(rawCodeText);
    if (!matchedFile) return;
    const ext = matchedFile.slice(matchedFile.lastIndexOf('.') + 1).toLowerCase();
    const span = doc.createElement('span');
    span.className = `telo-tok-file ext-${ext}`;
    span.setAttribute('data-file-ref', matchedFile);
    span.setAttribute('role', 'button');
    span.setAttribute('tabindex', '0');
    span.setAttribute('title', `点击在右侧边栏预览 ${matchedFile}`);
    span.textContent = rawCodeText;
    codeEl.parentNode?.replaceChild(span, codeEl);
  });

  // 4. Semantic inline badges in text nodes (skipping code/pre/a/button/already-converted chips)
  const TOKEN_RE =
    /(\[(?:出处|来源)[：:][^\]]+\]|(?:出处|来源|引自)[：:]\s*[《「『][^》」』]{2,90}[》」』]|(?:出处|来源|引自)[：:]\s*[\u4e00-\u9fa5A-Za-z0-9_()（）\s.-]{2,70}\.(?:pdf|docx?|xlsx?|pptx?|md|txt|csv|html?)|@Wiki:[\u4e00-\u9fa5A-Za-z0-9_《》-]+|(?<![A-Za-z0-9_])\/skill:[\u4e00-\u9fa5A-Za-z0-9_.-]+|(?<![A-Za-z0-9_])\/(?:btw|new|plan|clear|compact|export|repair|stop)\b|(?<![A-Za-z0-9_/:])[\u4e00-\u9fa5A-Za-z0-9_()（）….-]{1,80}\.(?:docx?|xlsx?|pptx?|pdf|md|markdown|txt|html?|csv|json|xml|ya?ml|png|jpg|jpeg|webp|gif|svg|rtf)\b|技能[「《]([^」》]{1,24})[」》]|@[\u4e00-\u9fa5A-Za-z0-9_-]{2,14})/gi;

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (
      parent &&
      !parent.closest('code, pre, a, button, .telo-md-table-bar, .telo-md-code-bar, .telo-tok-cite, .telo-tok-file') &&
      node.nodeValue &&
      TOKEN_RE.test(node.nodeValue)
    ) {
      textNodes.push(node as Text);
    }
    TOKEN_RE.lastIndex = 0;
    node = walker.nextNode();
  }

  const trimLeadingUnmatchedOpen = (raw: string): { prefix: string; body: string } => {
    let prefix = '';
    let body = raw;
    while (body.startsWith('.') && !body.startsWith('./')) {
      prefix += body[0];
      body = body.slice(1);
    }
    const stripBalanced = (openCh: string, closeCh: string) => {
      while (body.startsWith(openCh)) {
        const opens = body.split(openCh).length - 1;
        const closes = body.split(closeCh).length - 1;
        if (opens > closes) {
          prefix += openCh;
          body = body.slice(1);
        } else {
          break;
        }
      }
    };
    stripBalanced('(', ')');
    stripBalanced('（', '）');
    return { prefix, body };
  };

  for (const tn of textNodes) {
    const txt = tn.nodeValue || '';
    TOKEN_RE.lastIndex = 0;
    const frag = doc.createDocumentFragment();
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = TOKEN_RE.exec(txt)) !== null) {
      if (m.index > last) {
        frag.appendChild(doc.createTextNode(txt.slice(last, m.index)));
      }
      const token = m[0];
      const span = doc.createElement('span');
      if (
        token.startsWith('[出处') ||
        token.startsWith('[来源') ||
        token.startsWith('出处') ||
        token.startsWith('来源') ||
        token.startsWith('引自')
      ) {
        span.className = 'telo-tok-cite';
        span.setAttribute('data-cite-raw', token);
        span.setAttribute('role', 'button');
        span.setAttribute('tabindex', '0');
        span.setAttribute('title', '点击在右侧边栏查看原文并高亮出处');
        span.textContent = token.startsWith('[') && token.endsWith(']') ? token.slice(1, -1) : token;
        frag.appendChild(span);
      } else if (token.startsWith('@Wiki:')) {
        const title = token.slice(6);
        span.className = 'telo-tok-wiki';
        span.setAttribute('data-wiki-title', title);
        span.textContent = `Wiki · ${title}`;
        frag.appendChild(span);
      } else if (token.startsWith('/skill:')) {
        span.className = 'telo-tok-skill';
        span.textContent = token;
        frag.appendChild(span);
      } else if (token.startsWith('/')) {
        span.className = 'telo-tok-cmd';
        span.textContent = token;
        frag.appendChild(span);
      } else if (token.startsWith('技能')) {
        span.className = 'telo-tok-skill';
        span.textContent = token;
        frag.appendChild(span);
      } else if (token.startsWith('@')) {
        span.className = 'telo-tok-mention';
        span.textContent = token;
        frag.appendChild(span);
      } else {
        const { prefix, body } = trimLeadingUnmatchedOpen(token);
        const matchedFile = extractInlineFileRef(body);
        if (!matchedFile) {
          frag.appendChild(doc.createTextNode(token));
        } else {
          if (prefix) frag.appendChild(doc.createTextNode(prefix));
          const ext = matchedFile.slice(matchedFile.lastIndexOf('.') + 1).toLowerCase();
          span.className = `telo-tok-file ext-${ext}`;
          span.setAttribute('data-file-ref', matchedFile);
          span.setAttribute('role', 'button');
          span.setAttribute('tabindex', '0');
          span.setAttribute('title', `点击在右侧边栏预览 ${matchedFile}`);
          span.textContent = body;
          frag.appendChild(span);
        }
      }
      last = m.index + token.length;
    }
    if (last < txt.length) {
      frag.appendChild(doc.createTextNode(txt.slice(last)));
    }
    tn.parentNode?.replaceChild(frag, tn);
  }

  return doc.body.innerHTML;
}

export const RichMarkdown: React.FC<RichMarkdownProps> = ({
  content,
  onClickFileRef,
  onClickWikiRef,
  onClickCitation,
  onCopySuccess
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => enhanceMarkdownHtml(renderMarkdown(content)), [content]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const copyBtn = target.closest<HTMLButtonElement>('.telo-md-copy-btn');
      if (copyBtn) {
        const kind = copyBtn.getAttribute('data-copy');
        if (kind === 'code') {
          const codeText = copyBtn.closest('.telo-md-code-wrap')?.querySelector('pre code')?.textContent || '';
          if (codeText) {
            void navigator.clipboard?.writeText(codeText);
            onCopySuccess?.('已复制代码');
          }
        } else if (kind === 'table') {
          const table = copyBtn.closest('.telo-md-table-wrap')?.querySelector('table');
          if (table) {
            const rows = Array.from(table.querySelectorAll('tr')).map((tr) =>
              Array.from(tr.querySelectorAll('th, td'))
                .map((cell) => (cell.textContent || '').trim())
                .join('\t')
            );
            void navigator.clipboard?.writeText(rows.join('\n'));
            onCopySuccess?.('已复制表格内容');
          }
        }
        return;
      }

      const extractCiteQuote = (citeEl: HTMLElement, raw: string): string | undefined => {
        const block = citeEl.closest<HTMLElement>('p, li, td, blockquote');
        const blockText = (block?.textContent || '')
          .replace(raw, '')
          .replace(/\[(?:出处|来源)[：:][^\]]+\]/g, '')
          .trim();
        let combined = blockText;
        // When a citation lead-in line (`出处：《...》｜六、培养目标`) sits directly above a blockquote,
        // include the quoted passage so right-sidebar highlighting jumps to the exact excerpt.
        const nextEl = block?.nextElementSibling as HTMLElement | null;
        if (nextEl && (nextEl.tagName === 'BLOCKQUOTE' || (blockText.length < 48 && nextEl.tagName === 'P'))) {
          const nextText = (nextEl.textContent || '').trim();
          if (nextText) {
            combined = combined ? `${combined} ${nextText}` : nextText;
          }
        }
        const cleaned = combined.replace(/\s+/g, ' ').trim().slice(0, 220);
        return cleaned || undefined;
      };

      const citeChip = target.closest<HTMLElement>('[data-cite-raw]');
      if (citeChip && onClickCitation) {
        const raw = citeChip.getAttribute('data-cite-raw');
        if (raw) {
          onClickCitation(raw, extractCiteQuote(citeChip, raw));
        }
        return;
      }

      const fileChip = target.closest<HTMLElement>('[data-file-ref]');
      if (fileChip && onClickFileRef) {
        if (fileChip.tagName === 'A') {
          e.preventDefault();
        }
        const fname = fileChip.getAttribute('data-file-ref');
        if (fname) onClickFileRef(fname);
        return;
      }

      const wikiChip = target.closest<HTMLElement>('[data-wiki-title]');
      if (wikiChip && onClickWikiRef) {
        const title = wikiChip.getAttribute('data-wiki-title');
        if (title) onClickWikiRef(title);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target as HTMLElement | null;
      const fileChip = target?.closest<HTMLElement>('[data-file-ref]');
      if (fileChip && onClickFileRef) {
        e.preventDefault();
        const fname = fileChip.getAttribute('data-file-ref');
        if (fname) onClickFileRef(fname);
        return;
      }
      const citeChip = target?.closest<HTMLElement>('[data-cite-raw]');
      if (citeChip && onClickCitation) {
        e.preventDefault();
        const raw = citeChip.getAttribute('data-cite-raw');
        if (raw) {
          const block = citeChip.closest<HTMLElement>('p, li, td, blockquote');
          const blockText = (block?.textContent || '')
            .replace(raw, '')
            .replace(/\[(?:出处|来源)[：:][^\]]+\]/g, '')
            .trim();
          const nextEl = block?.nextElementSibling as HTMLElement | null;
          const nextText =
            nextEl && (nextEl.tagName === 'BLOCKQUOTE' || (blockText.length < 48 && nextEl.tagName === 'P'))
              ? (nextEl.textContent || '').trim()
              : '';
          const cleanedQuote = [blockText, nextText].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 220);
          onClickCitation(raw, cleanedQuote || undefined);
        }
      }
    };
    el.addEventListener('click', onClick);
    el.addEventListener('keydown', onKeyDown);
    return () => {
      el.removeEventListener('click', onClick);
      el.removeEventListener('keydown', onKeyDown);
    };
  }, [onClickFileRef, onClickWikiRef, onClickCitation, onCopySuccess]);

  return <div ref={ref} className="md-body telo-rich-md" dangerouslySetInnerHTML={{ __html: html }} />;
};

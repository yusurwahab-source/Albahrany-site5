// The article editor (TipTap, MIT licence). Bundled by _worker/scripts/build-admin.mjs and served
// only inside the dashboard, never on the public site.
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';

function create(element, html, { placeholder = '', dir = 'rtl', onChange } = {}) {
  const editor = new Editor({
    element,
    content: html || '',
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4] },
        codeBlock: false,
        link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto', 'tel'], HTMLAttributes: { rel: null, target: null } },
      }),
      Image.configure({ inline: false, allowBase64: false }),
      Table.configure({ resizable: false }),
      TableRow, TableHeader, TableCell,
      Placeholder.configure({ placeholder }),
    ],
    editorProps: {
      attributes: { class: 'ed-content', dir, spellcheck: 'true' },
      // pasted text from ChatGPT, Claude, Word…: drop inline styles, classes and colours; keep structure
      transformPastedHTML(h) {
        return h
          .replace(/<(style|script|meta|link)[^>]*>[\s\S]*?<\/\1>/gi, '')
          .replace(/<(meta|link)[^>]*>/gi, '')
          .replace(/\s(style|class|id|data-[\w-]+)="[^"]*"/gi, '')
          .replace(/<h1(\s|>)/gi, '<h2$1').replace(/<\/h1>/gi, '</h2>');
      },
    },
    onUpdate: () => { if (onChange) onChange(); },
  });
  return editor;
}

window.ABEditor = { create };

import { mergeAttributes, Node } from '@tiptap/core';
import { defaultMarkdownSerializer } from 'prosemirror-markdown';

function isRelativeAssetPath(value: string): boolean {
  if (!value) return false;
  if (value.startsWith('#') || value.startsWith('/') || value.startsWith('?')) {
    return false;
  }
  return !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value);
}

function isAbsoluteLocalFilePath(value: string): boolean {
  return /^(?:\/Users\/|\/private\/|\/var\/|\/Volumes\/|\/Library\/)/.test(value);
}

function toFileUrl(value: string): string {
  try {
    return `file://${encodeURI(decodeURI(value)).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
  } catch {
    return `file://${encodeURI(value).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
  }
}

function resolveImageSrc(value: string | null | undefined): string | null | undefined {
  if (!value) {
    return value;
  }
  // @spec EDITOR-GPDOC-CODE-002, EDITOR-GPDOC-CODE-009
  const nativeRenderSources =
    typeof window !== 'undefined' &&
    (window as any).gpdocLocalImageRenderSources &&
    typeof (window as any).gpdocLocalImageRenderSources === 'object'
      ? (window as any).gpdocLocalImageRenderSources as Record<string, unknown>
      : null;
  const nativeRenderSource = nativeRenderSources?.[value];
  if (typeof nativeRenderSource === 'string' && nativeRenderSource.startsWith('data:image/')) {
    return nativeRenderSource;
  }
  if (isAbsoluteLocalFilePath(value)) {
    return toFileUrl(value);
  }
  if (!isRelativeAssetPath(value)) return value;
  const baseHref =
    typeof window !== 'undefined' &&
    typeof (window as any).gpdocDocumentBaseHref === 'string'
      ? (window as any).gpdocDocumentBaseHref
      : '';
  if (!baseHref) {
    return value;
  }
  try {
    return new URL(value, baseHref).toString();
  } catch {
    return value;
  }
}

export const Image = Node.create({
  name: 'image',

  inline: true,

  group: 'inline',

  draggable: true,

  atom: true,

  addAttributes() {
    return {
      src: {
        default: null,
      },
      alt: {
        default: null,
      },
      title: {
        default: null,
      },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const originalSrc =
      typeof HTMLAttributes?.src === 'string' ? HTMLAttributes.src : null;
    const resolvedSrc = resolveImageSrc(originalSrc);
    const attributes =
      resolvedSrc && resolvedSrc !== originalSrc
        ? mergeAttributes(HTMLAttributes, {
            src: resolvedSrc,
            'data-gpdoc-original-src': originalSrc,
          })
        : mergeAttributes(HTMLAttributes);

    return ['img', attributes];
  },

  addStorage() {
    return {
      markdown: {
        serialize: defaultMarkdownSerializer.nodes.image,
        parse: {},
      },
    };
  },
});

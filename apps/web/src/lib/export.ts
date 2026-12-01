import { CodePrismExtension } from "@lexical/code-prism";
import { buildEditorFromExtensions } from "@lexical/extension";
import { $generateHtmlFromNodes } from "@lexical/html";
import {
  $convertToMarkdownString,
  MdastCommonMarkExtension,
  MdastExtension,
  MdastGfmExtension,
  MdastHtmlExtension,
} from "@lexical/mdast";
import { RichTextExtension } from "@lexical/rich-text";
import { createYBinding, createYDoc } from "@lexical/y";
import { loadYOffline, openYOfflineStore } from "@lexical/y/offline";
import * as Y from "@y/y";
import { defineExtension } from "lexical";

import { NeonRealtimeProvider } from "@/lib/neon-realtime-provider";

const exportExtension = defineExtension({
  name: "@baretext/export",
  dependencies: [
    RichTextExtension,
    CodePrismExtension,
    MdastExtension,
    MdastCommonMarkExtension,
    MdastGfmExtension,
    MdastHtmlExtension,
  ],
});

export type ExportFormat = "html" | "markdown";

export async function exportNote(
  noteId: string,
  format: ExportFormat,
): Promise<string> {
  const doc = createYDoc();

  // 1. Try to load local offline state from @lexical/y/offline store
  if (typeof window !== "undefined" && window.indexedDB) {
    try {
      const opened = await openYOfflineStore({
        idb: {
          indexedDB: window.indexedDB,
          IDBKeyRange: window.IDBKeyRange,
        },
      });

      if (opened.ok) {
        const store = opened.value;
        const loadedRes = await loadYOffline({ store, key: noteId });
        if (loadedRes.ok && loadedRes.value?.state) {
          Y.applyUpdate(doc, loadedRes.value.state, "local");
        }
      }
    } catch (err) {
      console.warn("Failed to read offline state for export:", err);
    }
  }

  // 2. If online, fetch latest changes from Neon Realtime
  if (typeof navigator !== "undefined" && navigator.onLine) {
    const provider = new NeonRealtimeProvider({ doc, noteId });
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeout = new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, 1500);
      });
      await Promise.race([provider.connect().catch(() => {}), timeout]);
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      provider.destroy();
    }
  }

  // 3. Bind Y doc to headless Lexical editor
  const editor = buildEditorFromExtensions(exportExtension);
  const binding = createYBinding(editor, {
    doc,
    schemaVersion: 1,
    synced: true,
    onStatus: () => {},
  });

  try {
    // 4. Serialize
    return editor.read(() =>
      format === "html"
        ? $generateHtmlFromNodes(editor)
        : $convertToMarkdownString(),
    );
  } finally {
    binding.dispose();
    doc.destroy();
  }
}

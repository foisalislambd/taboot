import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";
// Inline the worker. GitHub Pages cannot send Cross-Origin-Resource-Policy,
// and a service worker cannot attach it to a module worker (the request is
// no-cors, so the response becomes opaque and COEP blocks it). A blob URL
// is same-origin and does not need that header.
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker&inline";
import { detectLanguage } from "@taboot/kernel";

self.MonacoEnvironment = {
  getWorker: () => new editorWorker(),
};

interface Props {
  path: string | null;
  content: string;
  theme?: "vs-dark" | "vs";
  /**
   * Bumped when files change outside the editor (sample reset, guest
   * write). Typing does not bump it, so this is what tells the editor
   * to reload a file whose text matches the last rendered prop.
   */
  filesVersion: number;
  /** All current project paths, so models of deleted files are disposed. */
  paths: string[];
  onChange: (path: string, content: string) => void;
}

export default function EditorPane({ path, content, filesVersion, paths, onChange, theme = "vs-dark" }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const pathRef = useRef<string | null>(null);
  const suppressRef = useRef(false);
  const modelsRef = useRef(new Set<monaco.Uri>());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // The host div is ALWAYS mounted: unmounting it (e.g. to show an
  // "empty" message) would orphan the editor on a detached node and the
  // creation effect ([]) would never re-run for the new host.
  useEffect(() => {
    if (!hostRef.current || editorRef.current) return;
    const editor = monaco.editor.create(hostRef.current, {
      theme,
      automaticLayout: true,
      fontSize: 13.5,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      padding: { top: 10 },
    });
    editorRef.current = editor;
    const hook = window as Window & {
      __tabootGetEditor?: () => string;
      __tabootSetEditor?: (value: string) => void;
    };
    hook.__tabootGetEditor = () => editor.getModel()?.getValue() ?? "";
    hook.__tabootSetEditor = (value: string) => {
      editor.getModel()?.setValue(value);
    };
    const sub = editor.onDidChangeModelContent(() => {
      if (suppressRef.current || !pathRef.current) return;
      onChangeRef.current(pathRef.current, editor.getValue());
    });
    const models = modelsRef.current;
    return () => {
      sub.dispose();
      editor.dispose();
      editorRef.current = null;
      for (const uri of models) monaco.editor.getModel(uri)?.dispose();
      models.clear();
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    pathRef.current = path;
    if (!path) {
      editor.setModel(null);
      return;
    }
    const uri = monaco.Uri.file(path);
    let model = monaco.editor.getModel(uri);
    if (!model) {
      model = monaco.editor.createModel(content, detectLanguage(path).monacoLanguage, uri);
      modelsRef.current.add(uri);
    } else if (model.getValue() !== content) {
      // External change to the open file (guest write, host-side
      // tool write, template replace): sync it in, guarded so it is not echoed
      // back as a user edit.
      suppressRef.current = true;
      model.setValue(content);
      suppressRef.current = false;
    }
    editor.setModel(model);
    monaco.editor.setTheme(theme);
  }, [path, content, filesVersion, theme]);

  // Dispose models whose files were deleted, so they (and their undo
  // stacks) do not accumulate for the life of the page.
  useEffect(() => {
    const live = new Set(paths.map((p) => monaco.Uri.file(p).toString()));
    for (const uri of [...modelsRef.current]) {
      if (!live.has(uri.toString())) {
        if (editorRef.current?.getModel()?.uri.toString() !== uri.toString()) {
          monaco.editor.getModel(uri)?.dispose();
        }
        modelsRef.current.delete(uri);
      }
    }
  }, [paths]);

  return (
    <div className="editor-wrap">
      <div className="editor-host" ref={hostRef} />
      {!path && <div className="editor-empty">Select a file, or create one to start coding.</div>}
    </div>
  );
}

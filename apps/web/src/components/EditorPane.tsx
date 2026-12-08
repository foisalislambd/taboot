import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { detectLanguage } from "@taboot/kernel";

self.MonacoEnvironment = {
  getWorker: () => new editorWorker(),
};

interface Props {
  path: string | null;
  content: string;
  onChange: (path: string, content: string) => void;
}

export default function EditorPane({ path, content, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const pathRef = useRef<string | null>(null);
  const suppressRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!hostRef.current || editorRef.current) return;
    const editor = monaco.editor.create(hostRef.current, {
      theme: "vs-dark",
      automaticLayout: true,
      fontSize: 13.5,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      padding: { top: 10 },
    });
    editorRef.current = editor;
    const sub = editor.onDidChangeModelContent(() => {
      if (suppressRef.current || !pathRef.current) return;
      onChangeRef.current(pathRef.current, editor.getValue());
    });
    return () => {
      sub.dispose();
      editor.dispose();
      editorRef.current = null;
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
    } else if (model.getValue() !== content) {
      suppressRef.current = true;
      model.setValue(content);
      suppressRef.current = false;
    }
    editor.setModel(model);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  if (!path) {
    return <div className="editor-empty">Select a file, or create one to start coding.</div>;
  }
  return <div className="editor-host" ref={hostRef} />;
}

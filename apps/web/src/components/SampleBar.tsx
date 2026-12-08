import type { ProjectTemplate } from "@taboot/kernel";

interface Props {
  templates: readonly ProjectTemplate[];
  activeId: string | null;
  onPick: (template: ProjectTemplate) => void;
}

/** The sample picker: one button per language, with a short mark. */
export default function SampleBar({ templates, activeId, onPick }: Props) {
  return (
    <div className="samples" role="toolbar" aria-label="Samples">
      <span className="samples-label">Samples</span>
      <div className="sample-row">
        {templates.map((template) => (
          <button
            key={template.id}
            type="button"
            className={template.id === activeId ? "sample active" : "sample"}
            aria-pressed={template.id === activeId}
            title={template.description}
            onClick={() => onPick(template)}
          >
            <span className="sample-mark" aria-hidden="true">
              {template.mark}
            </span>
            {template.name}
          </button>
        ))}
      </div>
    </div>
  );
}

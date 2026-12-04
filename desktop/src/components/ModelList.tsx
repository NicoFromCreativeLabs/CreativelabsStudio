import "./models.css";

export function ModelList({ models }: { models: ModelStatus["models"] }) {
  return (
    <ul className="model-list">
      {models.map((m) => (
        <li key={m.key} className={m.found ? "found" : ""} title={m.path ?? "Not found yet"}>
          <i aria-hidden="true">{m.found ? "✓" : "↓"}</i>
          <span>{m.label}</span>
          <em>{m.found ? "found" : `${m.size_gb} GB to download`}</em>
        </li>
      ))}
    </ul>
  );
}

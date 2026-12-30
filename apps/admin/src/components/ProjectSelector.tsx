import { useState, type FormEvent } from "react";
import type { CreateProjectInput, ProjectRecord } from "@opsgate/shared";

interface ProjectSelectorProps {
  projects: ProjectRecord[];
  selectedProjectId: string;
  isOwner: boolean;
  busy: boolean;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (input: CreateProjectInput) => Promise<boolean>;
}

export function ProjectSelector({
  projects,
  selectedProjectId,
  isOwner,
  busy,
  onSelectProject,
  onCreateProject,
}: ProjectSelectorProps) {
  const [showForm, setShowForm] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [repoUrl, setRepoUrl] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();

    const created = await onCreateProject({
      slug: slug.trim(),
      name: name.trim(),
      description: description.trim(),
      repoUrl: repoUrl.trim() || undefined,
    });

    if (created) {
      setSlug("");
      setName("");
      setDescription("");
      setRepoUrl("");
      setShowForm(false);
    }
  }

  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div className="row">
          <strong style={{ fontSize: 13 }}>관제 프로젝트:</strong>
          <select
            className="input"
            style={{ width: "auto", minWidth: 220 }}
            value={selectedProjectId}
            onChange={(event) => onSelectProject(event.target.value)}
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name} ({project.slug})
              </option>
            ))}
          </select>
        </div>
        {isOwner && (
          <button className="btn" type="button" onClick={() => setShowForm((prev) => !prev)}>
            {showForm ? "닫기" : "+ 새 프로젝트 연결"}
          </button>
        )}
      </div>

      {showForm && isOwner && (
        <form onSubmit={(event) => void handleSubmit(event)} className="inline-form">
          <input
            className="input"
            placeholder="slug (예: smartowl-cs)"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            required
          />
          <input
            className="input"
            placeholder="프로젝트 이름"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
          <input
            className="input"
            placeholder="설명 (선택)"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <input
            className="input"
            placeholder="GitHub Repo URL (선택, 내부망 자동 차단)"
            value={repoUrl}
            onChange={(event) => setRepoUrl(event.target.value)}
          />
          <button className="btn primary" type="submit" disabled={busy}>
            등록
          </button>
        </form>
      )}
    </section>
  );
}

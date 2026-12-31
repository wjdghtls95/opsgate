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
  const [discordChannelId, setDiscordChannelId] = useState("");
  const [notionDatabaseId, setNotionDatabaseId] = useState("");
  const [jiraProjectKey, setJiraProjectKey] = useState("");
  const [repoUrl, setRepoUrl] = useState("");

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();

    const created = await onCreateProject({
      slug: slug.trim(),
      name: name.trim(),
      description: description.trim(),
      discordChannelId: discordChannelId.trim() || undefined,
      notionDatabaseId: notionDatabaseId.trim() || undefined,
      jiraProjectKey: jiraProjectKey.trim() || undefined,
      repoUrl: repoUrl.trim() || undefined,
    });

    if (created) {
      setSlug("");
      setName("");
      setDescription("");
      setDiscordChannelId("");
      setNotionDatabaseId("");
      setJiraProjectKey("");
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

      {selectedProject && (
        <div className="row muted" style={{ marginTop: 8, fontSize: 12 }}>
          <span>
            Discord 채널: <code>{selectedProject.discordChannelId || ".env 기본값"}</code>
          </span>
          <span>·</span>
          <span>
            Notion DB: <code>{selectedProject.notionDatabaseId || ".env 기본값"}</code>
          </span>
          <span>·</span>
          <span>
            Jira 키: <code>{selectedProject.jiraProjectKey || ".env 기본값"}</code>
          </span>
        </div>
      )}

      {showForm && isOwner && (
        <form onSubmit={(event) => void handleSubmit(event)} className="project-form">
          <div className="form-field-row">
            <label htmlFor="proj-name">프로젝트 이름 *</label>
            <input
              id="proj-name"
              className="input"
              placeholder="예: 결제 운영 서비스"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>

          <div className="form-field-row">
            <label htmlFor="proj-slug">슬러그 (ID용) *</label>
            <input
              id="proj-slug"
              className="input"
              placeholder="영문 소문자·숫자·하이픈 (예: payments-ops)"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              required
            />
          </div>

          <div className="form-field-row">
            <label htmlFor="proj-desc">설명 (선택)</label>
            <input
              id="proj-desc"
              className="input"
              placeholder="예: 결제·환불 CS 및 장애 분석"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>

          <div className="form-field-row">
            <label htmlFor="proj-discord">Discord 채널 ID (선택)</label>
            <input
              id="proj-discord"
              className="input"
              placeholder="17~20자리 숫자 (비우면 .env 기본 채널 사용)"
              value={discordChannelId}
              onChange={(event) => setDiscordChannelId(event.target.value)}
            />
          </div>

          <div className="form-field-row">
            <label htmlFor="proj-notion">Notion DB ID (선택)</label>
            <input
              id="proj-notion"
              className="input"
              placeholder="32자리 ID (비우면 .env 기본 DB 사용)"
              value={notionDatabaseId}
              onChange={(event) => setNotionDatabaseId(event.target.value)}
            />
          </div>

          <div className="form-field-row">
            <label htmlFor="proj-jira">Jira 프로젝트 키 (선택)</label>
            <input
              id="proj-jira"
              className="input"
              placeholder="예: PAY (비우면 .env 기본 프로젝트 사용)"
              value={jiraProjectKey}
              onChange={(event) => setJiraProjectKey(event.target.value)}
            />
          </div>

          <div className="form-field-row">
            <label htmlFor="proj-repo">Git 저장소 URL (선택)</label>
            <input
              id="proj-repo"
              className="input"
              placeholder="https://github.com/org/repo (내부망 주소 자동 차단)"
              value={repoUrl}
              onChange={(event) => setRepoUrl(event.target.value)}
            />
          </div>

          <div className="form-field-actions">
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? "등록 중..." : "프로젝트 등록"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

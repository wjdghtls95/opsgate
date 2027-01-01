import { useEffect, useState, type FormEvent } from "react";
import type {
  CreateProjectInput,
  ProjectOpsLinks,
  ProjectRecord,
  UpdateProjectOpsLinksInput,
} from "@opsgate/shared";

interface ProjectSelectorProps {
  projects: ProjectRecord[];
  selectedProjectId: string;
  isOwner: boolean;
  canEditOpsLinks: boolean;
  busy: boolean;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (input: CreateProjectInput) => Promise<boolean>;
  onUpdateOpsLinks: (projectId: string, input: UpdateProjectOpsLinksInput) => Promise<boolean>;
}

const OPS_LINK_ITEMS: ReadonlyArray<{
  key: keyof ProjectOpsLinks;
  label: string;
  placeholder: string;
}> = [
  { key: "grafanaUrl", label: "Grafana", placeholder: "https://grafana.example.com/d/service" },
  { key: "logsUrl", label: "로그", placeholder: "https://logs.example.com/discover" },
  { key: "costUrl", label: "비용", placeholder: "https://console.aws.amazon.com/cost-management" },
  { key: "infraUrl", label: "인프라 시각화", placeholder: "https://infra.example.com/projects/app" },
  { key: "runbookUrl", label: "런북", placeholder: "https://docs.example.com/runbooks/app" },
];

function isSafeDisplayHref(url: string | null | undefined): url is string {
  return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

export function ProjectSelector({
  projects,
  selectedProjectId,
  isOwner,
  canEditOpsLinks,
  busy,
  onSelectProject,
  onCreateProject,
  onUpdateOpsLinks,
}: ProjectSelectorProps) {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showLinksForm, setShowLinksForm] = useState(false);

  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [discordChannelId, setDiscordChannelId] = useState("");
  const [notionDatabaseId, setNotionDatabaseId] = useState("");
  const [jiraProjectKey, setJiraProjectKey] = useState("");
  const [repoUrl, setRepoUrl] = useState("");

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;

  const [linkDraft, setLinkDraft] = useState<Record<keyof ProjectOpsLinks, string>>({
    grafanaUrl: "",
    logsUrl: "",
    costUrl: "",
    infraUrl: "",
    runbookUrl: "",
  });

  useEffect(() => {
    const links = selectedProject?.opsLinks ?? {};
    setLinkDraft({
      grafanaUrl: links.grafanaUrl ?? "",
      logsUrl: links.logsUrl ?? "",
      costUrl: links.costUrl ?? "",
      infraUrl: links.infraUrl ?? "",
      runbookUrl: links.runbookUrl ?? "",
    });
  }, [selectedProject]);

  async function handleCreateSubmit(event: FormEvent) {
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
      setShowCreateForm(false);
    }
  }

  async function handleLinksSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selectedProject) {
      return;
    }

    const updated = await onUpdateOpsLinks(selectedProject.id, {
      grafanaUrl: linkDraft.grafanaUrl.trim() || null,
      logsUrl: linkDraft.logsUrl.trim() || null,
      costUrl: linkDraft.costUrl.trim() || null,
      infraUrl: linkDraft.infraUrl.trim() || null,
      runbookUrl: linkDraft.runbookUrl.trim() || null,
    });

    if (updated) {
      setShowLinksForm(false);
    }
  }

  const configuredShortcuts = selectedProject
    ? [
        ...OPS_LINK_ITEMS.flatMap((item) => {
          const href = selectedProject.opsLinks?.[item.key];
          return isSafeDisplayHref(href) ? [{ label: item.label, href }] : [];
        }),
        ...(isSafeDisplayHref(selectedProject.repoUrl)
          ? [{ label: "Git 저장소", href: selectedProject.repoUrl }]
          : []),
      ]
    : [];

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
        <div className="row">
          {canEditOpsLinks && selectedProject && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                setShowLinksForm((prev) => !prev);
                setShowCreateForm(false);
              }}
            >
              {showLinksForm ? "링크 편집 닫기" : "운영 링크 편집"}
            </button>
          )}
          {isOwner && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                setShowCreateForm((prev) => !prev);
                setShowLinksForm(false);
              }}
            >
              {showCreateForm ? "닫기" : "+ 새 프로젝트 연결"}
            </button>
          )}
        </div>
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

      {selectedProject && (
        <div className="row" style={{ marginTop: 10, fontSize: 12 }}>
          <span className="muted">운영 바로가기:</span>
          {configuredShortcuts.length > 0 ? (
            configuredShortcuts.map((shortcut) => (
              <a
                key={shortcut.label}
                className="ops-link-chip"
                href={shortcut.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {shortcut.label} ↗
              </a>
            ))
          ) : (
            <span className="muted">
              등록된 외부 링크 없음 (Grafana·로그·비용·인프라 시각화 링크를 연결할 수 있습니다)
            </span>
          )}
        </div>
      )}

      {showLinksForm && canEditOpsLinks && selectedProject && (
        <form onSubmit={(event) => void handleLinksSubmit(event)} className="project-form">
          <div className="muted" style={{ fontSize: 12 }}>
            알람 웹훅 수신 주소:{" "}
            <code>{`POST /webhooks/alerts?project=${selectedProject.slug}`}</code> (빈 칸으로
            저장하면 해당 링크가 삭제됩니다)
          </div>

          {OPS_LINK_ITEMS.map((item) => (
            <div key={item.key} className="form-field-row">
              <label htmlFor={`ops-link-${item.key}`}>{item.label} URL</label>
              <input
                id={`ops-link-${item.key}`}
                className="input"
                type="url"
                placeholder={item.placeholder}
                value={linkDraft[item.key]}
                onChange={(event) =>
                  setLinkDraft((prev) => ({ ...prev, [item.key]: event.target.value }))
                }
              />
            </div>
          ))}

          <div className="form-field-actions">
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? "저장 중..." : "운영 링크 저장"}
            </button>
          </div>
        </form>
      )}

      {showCreateForm && isOwner && (
        <form onSubmit={(event) => void handleCreateSubmit(event)} className="project-form">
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

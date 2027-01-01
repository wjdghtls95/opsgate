import { useCallback, useEffect, useState } from "react";
import type {
  ApprovalDecision,
  ConnectorCheckResult,
  ConnectorName,
  ConnectorStatus,
  CreateGuardrailInput,
  CreateProjectInput,
  CreateResolutionInput,
  CreateUserInput,
  ErrorLogRecord,
  GuardrailRecord,
  InitialSetupInput,
  OutboxJob,
  ProjectRecord,
  RecordPublishCheckpointInput,
  RunRecord,
  UpdateProjectOpsLinksInput,
  UserPublic,
  UserRole,
} from "@opsgate/shared";
import type { AdminTabKey } from "./api/api.types";
import { opsgateApi } from "./api/opsgate.api";
import { ConnectorCards } from "./components/ConnectorCards";
import { HeaderBar } from "./components/HeaderBar";
import { ProjectSelector } from "./components/ProjectSelector";
import { ErrorsTab } from "./pages/ErrorsTab";
import { GuardrailsTab } from "./pages/GuardrailsTab";
import { LoginPage } from "./pages/LoginPage";
import { OutboxTab } from "./pages/OutboxTab";
import { RunsTab } from "./pages/RunsTab";
import { UsersTab } from "./pages/UsersTab";
import { parseThreadLines } from "./utils/thread-parser";

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function App() {
  const [user, setUser] = useState<UserPublic | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [requiresSetupCode, setRequiresSetupCode] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [tab, setTab] = useState<AdminTabKey>("runs");
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("proj_default");
  const [connectors, setConnectors] = useState<ConnectorStatus[]>([]);
  const [connectorCheckResults, setConnectorCheckResults] = useState<
    Partial<Record<ConnectorName, ConnectorCheckResult>>
  >({});
  const [checkingConnector, setCheckingConnector] = useState<ConnectorName | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [guardrails, setGuardrails] = useState<GuardrailRecord[]>([]);
  const [outbox, setOutbox] = useState<OutboxJob[]>([]);
  const [errors, setErrors] = useState<ErrorLogRecord[]>([]);
  const [users, setUsers] = useState<UserPublic[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      return window.localStorage.getItem("opsgate_theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem("opsgate_theme", theme);
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [theme]);

  const refreshData = useCallback(async (activeUser: UserPublic, projectId: string) => {
    const [projectsRes, connectorsRes, runsRes, outboxRes, guardrailsRes] = await Promise.all([
      opsgateApi.listProjects(),
      opsgateApi.listConnectors(),
      opsgateApi.listRuns(projectId),
      opsgateApi.listOutbox(projectId),
      opsgateApi.listGuardrails(projectId),
    ]);

    setProjects(projectsRes.projects ?? []);
    setConnectors(connectorsRes.connectors ?? []);
    setRuns(runsRes.runs ?? []);
    setOutbox(outboxRes.jobs ?? []);
    setGuardrails(guardrailsRes.guardrails ?? []);

    if (activeUser.role === "owner" || activeUser.role === "approver") {
      const errorsRes = await opsgateApi.listErrorLogs();
      setErrors(errorsRes.errors ?? []);
    } else {
      setErrors([]);
    }

    if (activeUser.role === "owner") {
      const usersRes = await opsgateApi.listUsers();
      setUsers(usersRes.users ?? []);
    } else {
      setUsers([]);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const res = await opsgateApi.getMe();
        setUser(res.user);
        setNeedsSetup(false);
        await refreshData(res.user, selectedProjectId);
      } catch {
        setUser(null);
        try {
          const setup = await opsgateApi.getSetupStatus();
          setNeedsSetup(setup.needsSetup);
          setRequiresSetupCode(setup.requiresSetupCode);
        } catch {
          setNeedsSetup(false);
        }
      } finally {
        setAuthChecked(true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runAction<T>(task: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);

    try {
      return await task();
    } catch (err) {
      setError(toErrorMessage(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function handleLogin(email: string, password: string) {
    setBusy(true);
    setLoginError(null);

    try {
      const res = await opsgateApi.login(email, password);
      setUser(res.user);
      setNeedsSetup(false);
      await refreshData(res.user, selectedProjectId);
    } catch (err) {
      setLoginError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteSetup(input: InitialSetupInput) {
    setBusy(true);
    setLoginError(null);

    try {
      const res = await opsgateApi.completeInitialSetup(input);
      setUser(res.user);
      setNeedsSetup(false);
      setRequiresSetupCode(false);
      await refreshData(res.user, selectedProjectId);
    } catch (err) {
      setLoginError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await runAction(async () => {
      await opsgateApi.logout();
      setUser(null);
      setRuns([]);
      setErrors([]);
      setUsers([]);
      setOutbox([]);
    });
  }

  async function handleProjectChange(nextProjectId: string) {
    setSelectedProjectId(nextProjectId);

    if (!user) {
      return;
    }

    await runAction(() => refreshData(user, nextProjectId));
  }

  async function handleCreateProject(input: CreateProjectInput): Promise<boolean> {
    if (!user) {
      return false;
    }

    const created = await runAction(async () => {
      const res = await opsgateApi.createProject(input);
      setSelectedProjectId(res.project.id);
      await refreshData(user, res.project.id);
      return true;
    });

    return Boolean(created);
  }

  async function handleUpdateProjectOpsLinks(
    projectId: string,
    input: UpdateProjectOpsLinksInput,
  ): Promise<boolean> {
    if (!user) {
      return false;
    }

    const updated = await runAction(async () => {
      await opsgateApi.updateProjectOpsLinks(projectId, input);
      await refreshData(user, selectedProjectId);
      return true;
    });

    return Boolean(updated);
  }

  async function handleIngest(title: string, threadText: string): Promise<boolean> {
    if (!user) {
      return false;
    }

    const ok = await runAction(async () => {
      await opsgateApi.ingestThread({
        projectId: selectedProjectId,
        author: user.email,
        title,
        messages: parseThreadLines(threadText),
      });
      await refreshData(user, selectedProjectId);
      return true;
    });

    return Boolean(ok);
  }

  async function handleDecision(run: RunRecord, decision: ApprovalDecision) {
    if (!user) {
      return;
    }

    let reason: string | undefined;

    if (decision === "rejected") {
      reason = window.prompt("거부 사유를 입력해 주세요 (필수):") ?? "";

      if (!reason.trim()) {
        return;
      }
    } else if (decision === "held") {
      reason = window.prompt("보류 사유 (선택):") ?? undefined;
    }

    await runAction(async () => {
      await opsgateApi.decideApproval(run.id, decision, run.payloadHash, reason);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleRecordPublishCheckpoint(
    runId: string,
    input: RecordPublishCheckpointInput,
  ): Promise<boolean> {
    if (!user) {
      return false;
    }

    const ok = await runAction(async () => {
      await opsgateApi.recordPublishCheckpoint(runId, input);
      await refreshData(user, selectedProjectId);
      return true;
    });

    return Boolean(ok);
  }

  async function handleRetryOutbox(jobId: string) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.retryOutbox(jobId);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleResolveError(errorLogId: string) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.resolveErrorLog(errorLogId);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleCreateUser(input: CreateUserInput): Promise<boolean> {
    if (!user) {
      return false;
    }

    const created = await runAction(async () => {
      await opsgateApi.createUser(input);
      await refreshData(user, selectedProjectId);
      return true;
    });

    return Boolean(created);
  }

  async function handleChangeRole(userId: string, role: UserRole) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.updateUserRole(userId, role);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleUpdateUserDiscord(userId: string, discordUserId: string | null) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.updateUserDiscordId(userId, discordUserId);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleRecordResolution(runId: string, input: CreateResolutionInput): Promise<boolean> {
    if (!user) {
      return false;
    }

    const ok = await runAction(async () => {
      await opsgateApi.recordResolution(runId, input);
      await refreshData(user, selectedProjectId);
      return true;
    });

    return Boolean(ok);
  }

  async function handleCreateGuardrail(input: CreateGuardrailInput): Promise<boolean> {
    if (!user) {
      return false;
    }

    const ok = await runAction(async () => {
      await opsgateApi.createGuardrail(input);
      await refreshData(user, selectedProjectId);
      return true;
    });

    return Boolean(ok);
  }

  async function handleActivateGuardrail(id: string) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.activateGuardrail(id);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleRetireGuardrail(id: string, reason: string) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.retireGuardrail(id, reason);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleSupersedeGuardrail(id: string, ruleText: string) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.supersedeGuardrail(id, { ruleText, reviewDays: 90 });
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleExportGuardrails(includeSecurity: boolean) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      const exported = await opsgateApi.exportGuardrailsMarkdown(selectedProjectId, includeSecurity);

      // Prefer File System Access API so users can directly overwrite an existing OPS_GUARDRAILS.md
      // instead of accumulating browser download duplicates like `OPS_GUARDRAILS (1).md`.
      const pickerHost = window as Window & {
        showSaveFilePicker?: (options?: {
          suggestedName?: string;
          types?: Array<{ description?: string; accept: Record<string, string[]> }>;
        }) => Promise<{
          createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
        }>;
      };

      if (typeof pickerHost.showSaveFilePicker === "function") {
        try {
          const handle = await pickerHost.showSaveFilePicker({
            suggestedName: exported.filename,
            types: [{ description: "Markdown", accept: { "text/markdown": [".md"] } }],
          });
          const writable = await handle.createWritable();
          await writable.write(exported.markdown);
          await writable.close();
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            return;
          }
          // Fall back to standard browser download if picker is unavailable in embedded webview
        }
      }

      const blob = new Blob([exported.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = exported.filename;
      link.click();
      URL.revokeObjectURL(url);
    });
  }

  async function handleCopyGuardrails(includeSecurity: boolean): Promise<boolean> {
    if (!user) {
      return false;
    }

    const ok = await runAction(async () => {
      const exported = await opsgateApi.exportGuardrailsMarkdown(selectedProjectId, includeSecurity);
      await navigator.clipboard.writeText(exported.markdown);
      return true;
    });

    return Boolean(ok);
  }

  async function handleDeleteUser(target: UserPublic) {
    if (!user) {
      return;
    }

    if (!window.confirm(`${target.name} (${target.email}) 계정을 삭제할까요? 기존 세션이 즉시 만료됩니다.`)) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.deleteUser(target.id);
      await refreshData(user, selectedProjectId);
    });
  }

  async function handleChangeOwnPassword(currentPassword: string, newPassword: string): Promise<boolean> {
    if (!user) {
      return false;
    }

    const changed = await runAction(async () => {
      await opsgateApi.changeOwnPassword(currentPassword, newPassword);
      return true;
    });

    return Boolean(changed);
  }

  async function handleCheckConnector(target: ConnectorName) {
    if (!user) {
      return;
    }

    setCheckingConnector(target);
    setError(null);

    try {
      const response = await opsgateApi.checkConnector(target);
      setConnectorCheckResults((prev) => {
        const next = { ...prev };
        for (const item of response.results) {
          next[item.name] = item;
        }
        return next;
      });
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setCheckingConnector(null);
    }
  }

  if (!authChecked) {
    return (
      <div className="page">
        <div className="card login-box">세션 확인 중...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        busy={busy}
        error={loginError}
        needsSetup={needsSetup}
        requiresSetupCode={requiresSetupCode}
        onLogin={handleLogin}
        onCompleteSetup={handleCompleteSetup}
      />
    );
  }

  const canOperate = user.role === "owner" || user.role === "approver";
  const canManageGuardrails = user.role === "owner" || user.role === "developer";
  const isOwner = user.role === "owner";
  const unresolvedErrors = errors.filter((entry) => !entry.resolved).length;
  const activeGuardrailCount = guardrails.filter((g) => g.status === "active" && !g.isExpired).length;

  return (
    <div className="page">
      <HeaderBar
        user={user}
        busy={busy}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
        onRefresh={() => void refreshData(user, selectedProjectId)}
        onLogout={() => void handleLogout()}
      />

      <ProjectSelector
        projects={projects}
        selectedProjectId={selectedProjectId}
        isOwner={isOwner}
        canEditOpsLinks={canManageGuardrails}
        busy={busy}
        onSelectProject={(projectId) => void handleProjectChange(projectId)}
        onCreateProject={handleCreateProject}
        onUpdateOpsLinks={handleUpdateProjectOpsLinks}
      />

      <ConnectorCards
        connectors={connectors}
        checkResults={connectorCheckResults}
        checkingTarget={checkingConnector}
        canOperate={canOperate}
        onCheckConnector={handleCheckConnector}
      />

      <nav className="tabs">
        <button className={`tab ${tab === "runs" ? "active" : ""}`} onClick={() => setTab("runs")}>
          실행 & 승인 원장 ({runs.length})
        </button>
        <button className={`tab ${tab === "guardrails" ? "active" : ""}`} onClick={() => setTab("guardrails")}>
          재발 방지 규칙 ({activeGuardrailCount})
        </button>
        {canOperate && (
          <button className={`tab ${tab === "errors" ? "active" : ""}`} onClick={() => setTab("errors")}>
            에러 진단 ({unresolvedErrors} 미해결)
          </button>
        )}
        <button className={`tab ${tab === "outbox" ? "active" : ""}`} onClick={() => setTab("outbox")}>
          Outbox & DLQ ({outbox.length})
        </button>
        {isOwner && (
          <button className={`tab ${tab === "users" ? "active" : ""}`} onClick={() => setTab("users")}>
            계정·권한 관리 ({users.length})
          </button>
        )}
      </nav>

      {error && (
        <div className="alert-error" style={{ marginBottom: 16 }}>
          <strong>오류:</strong> {error}
        </div>
      )}

      {tab === "runs" && (
        <RunsTab
          currentUserId={user.id}
          runs={runs}
          canOperate={canOperate}
          canRecordResolution={canManageGuardrails}
          busy={busy}
          onIngest={handleIngest}
          onDecision={handleDecision}
          onRecordPublishCheckpoint={handleRecordPublishCheckpoint}
          onRecordResolution={handleRecordResolution}
        />
      )}

      {tab === "guardrails" && (
        <GuardrailsTab
          projectId={selectedProjectId}
          projectSlug={projects.find((p) => p.id === selectedProjectId)?.slug ?? "default"}
          guardrails={guardrails}
          canDraft={canManageGuardrails}
          isOwner={isOwner}
          busy={busy}
          onCreateDraft={handleCreateGuardrail}
          onActivate={handleActivateGuardrail}
          onRetire={handleRetireGuardrail}
          onSupersede={handleSupersedeGuardrail}
          onExportMarkdown={handleExportGuardrails}
          onCopyMarkdown={handleCopyGuardrails}
        />
      )}

      {tab === "errors" && canOperate && (
        <ErrorsTab errors={errors} busy={busy} onResolve={handleResolveError} />
      )}

      {tab === "outbox" && (
        <OutboxTab jobs={outbox} canOperate={canOperate} busy={busy} onRetry={handleRetryOutbox} />
      )}

      {tab === "users" && isOwner && (
        <UsersTab
          currentUserId={user.id}
          users={users}
          busy={busy}
          onCreateUser={handleCreateUser}
          onChangeRole={handleChangeRole}
          onUpdateDiscordId={handleUpdateUserDiscord}
          onDeleteUser={handleDeleteUser}
          onChangeOwnPassword={handleChangeOwnPassword}
        />
      )}
    </div>
  );
}

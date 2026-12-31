import { useCallback, useEffect, useState } from "react";
import type {
  ApprovalDecision,
  ConnectorCheckResult,
  ConnectorName,
  ConnectorStatus,
  CreateProjectInput,
  CreateUserInput,
  ErrorLogRecord,
  InitialSetupInput,
  OutboxJob,
  ProjectRecord,
  RunRecord,
  UserPublic,
  UserRole,
} from "@opsgate/shared";
import type { AdminTabKey } from "./api/api.types";
import { opsgateApi } from "./api/opsgate.api";
import { ConnectorCards } from "./components/ConnectorCards";
import { HeaderBar } from "./components/HeaderBar";
import { ProjectSelector } from "./components/ProjectSelector";
import { ErrorsTab } from "./pages/ErrorsTab";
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
  const [outbox, setOutbox] = useState<OutboxJob[]>([]);
  const [errors, setErrors] = useState<ErrorLogRecord[]>([]);
  const [users, setUsers] = useState<UserPublic[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshData = useCallback(async (activeUser: UserPublic, projectId: string) => {
    const [projectsRes, connectorsRes, runsRes, outboxRes] = await Promise.all([
      opsgateApi.listProjects(),
      opsgateApi.listConnectors(),
      opsgateApi.listRuns(projectId),
      opsgateApi.listOutbox(projectId),
    ]);

    setProjects(projectsRes.projects ?? []);
    setConnectors(connectorsRes.connectors ?? []);
    setRuns(runsRes.runs ?? []);
    setOutbox(outboxRes.jobs ?? []);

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

  async function handleIngest(title: string, threadText: string) {
    if (!user) {
      return;
    }

    await runAction(async () => {
      await opsgateApi.ingestThread({
        projectId: selectedProjectId,
        author: user.email,
        title,
        messages: parseThreadLines(threadText),
      });
      await refreshData(user, selectedProjectId);
    });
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
  const isOwner = user.role === "owner";
  const unresolvedErrors = errors.filter((entry) => !entry.resolved).length;

  return (
    <div className="page">
      <HeaderBar
        user={user}
        busy={busy}
        onRefresh={() => void refreshData(user, selectedProjectId)}
        onLogout={() => void handleLogout()}
      />

      <ProjectSelector
        projects={projects}
        selectedProjectId={selectedProjectId}
        isOwner={isOwner}
        busy={busy}
        onSelectProject={(projectId) => void handleProjectChange(projectId)}
        onCreateProject={handleCreateProject}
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
          busy={busy}
          onIngest={handleIngest}
          onDecision={handleDecision}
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

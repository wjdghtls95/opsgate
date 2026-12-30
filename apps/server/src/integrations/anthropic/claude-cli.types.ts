export interface ClaudeCliJsonEnvelope {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
}

export interface ClaudeCliExecResult {
  stdout: string;
  stderr: string;
}

export type ClaudeCliRunner = (
  command: string,
  args: string[],
  options: {
    timeoutMs: number;
    env: NodeJS.ProcessEnv;
  },
) => Promise<ClaudeCliExecResult>;

export interface ClaudeCliProviderOptions {
  cliPath: string;
  model: string;
  timeoutMs: number;
  runner?: ClaudeCliRunner;
}

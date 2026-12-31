import type { ActionItem, AnalysisReport, RunRecord } from "@opsgate/shared";
import type {
  CreatedDocPage,
  CreatedTicket,
  DocsTargetOptions,
  TrackerTargetOptions,
} from "../../src/integrations/integrations.types.js";
import { MockDocsAdapter, MockTrackerAdapter } from "../../src/integrations/mock/mock.adapters.js";

export class FaultInjectableDocsAdapter extends MockDocsAdapter {
  throwOnceMessage: string | null = null;
  delayMs = 0;
  callCount = 0;

  override async createSummaryPage(
    run: RunRecord,
    report: AnalysisReport,
    target?: DocsTargetOptions,
  ): Promise<CreatedDocPage> {
    this.callCount += 1;

    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }

    if (this.throwOnceMessage) {
      const message = this.throwOnceMessage;
      this.throwOnceMessage = null;
      throw new Error(message);
    }

    return super.createSummaryPage(run, report, target);
  }
}

export class FaultInjectableTrackerAdapter extends MockTrackerAdapter {
  throwOnceMessage: string | null = null;
  callCount = 0;

  override async createTicket(
    run: RunRecord,
    item: ActionItem,
    notionUrl?: string,
    target?: TrackerTargetOptions,
  ): Promise<CreatedTicket> {
    this.callCount += 1;

    if (this.throwOnceMessage) {
      const message = this.throwOnceMessage;
      this.throwOnceMessage = null;
      throw new Error(message);
    }

    return super.createTicket(run, item, notionUrl, target);
  }
}

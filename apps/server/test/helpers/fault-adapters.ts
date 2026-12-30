import { MockDocsAdapter } from "../../src/integrations/mock/mock.adapters.js";
import type { CreatedDocPage } from "../../src/integrations/integrations.types.js";
import type { AnalysisReport, RunRecord } from "@opsgate/shared";

export class FaultInjectableDocsAdapter extends MockDocsAdapter {
  throwOnceMessage: string | null = null;

  override async createSummaryPage(run: RunRecord, report: AnalysisReport): Promise<CreatedDocPage> {
    if (this.throwOnceMessage) {
      const message = this.throwOnceMessage;
      this.throwOnceMessage = null;
      throw new Error(message);
    }

    return super.createSummaryPage(run, report);
  }
}
